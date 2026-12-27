import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATE_PATH = path.resolve(__dirname, '../../.ai-quota.json');

function getTodayKey() {
  return new Date().toISOString().slice(0, 10);
}

function readBudgets() {
  return {
    commentary: Number(process.env.AI_BUDGET_COMMENTARY) || 30,
    ask: Number(process.env.AI_BUDGET_ASK) || 25,
    moderation: Number(process.env.AI_BUDGET_MODERATION) || 25,
    summary: Number(process.env.AI_BUDGET_SUMMARY) || 10,
    reserve: Number(process.env.AI_BUDGET_RESERVE) || 10,
  };
}

function getLimits() {
  return {
    rpm: Number(process.env.AI_RPM_LIMIT) || 10,
    rpd: Number(process.env.AI_DAILY_REQUEST_LIMIT) || 100,
    tpm: Number(process.env.AI_TPM_LIMIT) || 8000,
    tpd: Number(process.env.AI_DAILY_TOKEN_LIMIT) || 200000,
  };
}

function parseDurationMs(value) {
  if (!value || typeof value !== 'string') return 0;
  let totalMs = 0;
  const matches = value.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g);
  for (const [, numStr, unit] of matches) {
    const num = Number(numStr);
    if (unit === 'ms') totalMs += num;
    else if (unit === 's') totalMs += num * 1000;
    else if (unit === 'm') totalMs += num * 60_000;
    else if (unit === 'h') totalMs += num * 3_600_000;
  }
  return Math.ceil(totalMs);
}

function freshState() {
  return {
    date: getTodayKey(),
    dailyRequests: 0,
    dailyTokens: 0,
    byFeature: {
      commentary: 0,
      ask: 0,
      moderation: 0,
      summary: 0,
      reserve: 0,
    },
    minuteRequests: [],
    minuteTokens: [],
    cooldownUntil: 0,
    providerRemainingRequests: null,
    providerRemainingTokens: null,
    providerResetRequests: null,
    providerResetTokens: null,
  };
}

let statePath = DEFAULT_STATE_PATH;
let persistEnabled = process.env.NODE_ENV !== 'test';
let state = loadState();

function loadState() {
  if (!persistEnabled) return freshState();
  try {
    if (fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed?.date === getTodayKey()) {
        return {
          ...freshState(),
          ...parsed,
          byFeature: { ...freshState().byFeature, ...(parsed.byFeature || {}) },
        };
      }
    }
  } catch {
    // Corrupted state file: start fresh
  }
  return freshState();
}

function saveState() {
  if (!persistEnabled) return;
  try {
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // Ignore write failures cleanly
  }
}

function pruneMinuteWindows(now) {
  if (state.date !== getTodayKey()) {
    state = freshState();
  }
  const cutoff = now - 60_000;
  state.minuteRequests = state.minuteRequests.filter((ts) => ts > cutoff);
  state.minuteTokens = state.minuteTokens.filter((entry) => entry.ts > cutoff);
}

export function tryReserveQuota(feature, estimatedTokens = 300) {
  const now = Date.now();
  pruneMinuteWindows(now);

  if (state.cooldownUntil > now) {
    return {
      allowed: false,
      reason: 'Provider cooldown active after rate limit',
      retryAfterMs: state.cooldownUntil - now,
    };
  }

  const limits = getLimits();
  const budgets = readBudgets();

  if (state.dailyRequests >= limits.rpd) {
    return { allowed: false, reason: 'Daily request limit reached' };
  }

  if (state.dailyTokens + estimatedTokens > limits.tpd) {
    return { allowed: false, reason: 'Daily token limit reached' };
  }

  if (state.minuteRequests.length >= limits.rpm) {
    return { allowed: false, reason: 'Per-minute request limit reached' };
  }

  const minuteTokenTotal = state.minuteTokens.reduce((s, e) => s + e.tokens, 0);
  if (minuteTokenTotal + estimatedTokens > limits.tpm) {
    return { allowed: false, reason: 'Per-minute token limit reached' };
  }

  const usedFeature = state.byFeature[feature] || 0;
  const featureBudget = budgets[feature] ?? 0;

  if (usedFeature >= featureBudget) {
    // Reserve budget can only be used by user-facing features (ask, moderation, summary)
    const userFacing = feature === 'ask' || feature === 'moderation' || feature === 'summary';
    if (!userFacing || state.byFeature.reserve >= budgets.reserve) {
      return {
        allowed: false,
        reason: `Daily quota budget exhausted for ${feature}`,
      };
    }
    state.byFeature.reserve += 1;
  } else {
    state.byFeature[feature] = usedFeature + 1;
  }

  // Synchronously reserve so concurrent calls cannot exceed limits
  state.dailyRequests += 1;
  state.minuteRequests.push(now);
  state.minuteTokens.push({ ts: now, tokens: estimatedTokens });
  state.dailyTokens += estimatedTokens;
  saveState();

  return {
    allowed: true,
    reservationTokens: estimatedTokens,
  };
}

export function recordQuotaOutcome({
  estimatedTokens = 0,
  actualTokens = null,
  headers = null,
  status = 200,
}) {
  const now = Date.now();
  pruneMinuteWindows(now);

  if (typeof actualTokens === 'number' && actualTokens >= 0) {
    const delta = actualTokens - estimatedTokens;
    state.dailyTokens = Math.max(0, state.dailyTokens + delta);
    if (state.minuteTokens.length > 0) {
      const last = state.minuteTokens[state.minuteTokens.length - 1];
      last.tokens = Math.max(0, last.tokens + delta);
    }
  }

  if (headers) {
    const remReq = headers.get?.('x-ratelimit-remaining-requests');
    const remTok = headers.get?.('x-ratelimit-remaining-tokens');
    const resetReq = headers.get?.('x-ratelimit-reset-requests');
    const resetTok = headers.get?.('x-ratelimit-reset-tokens');

    if (remReq !== null && remReq !== undefined) {
      state.providerRemainingRequests = Number(remReq);
    }
    if (remTok !== null && remTok !== undefined) {
      state.providerRemainingTokens = Number(remTok);
    }
    if (resetReq) state.providerResetRequests = resetReq;
    if (resetTok) state.providerResetTokens = resetTok;

    if (status === 429) {
      const cooldownMs = Math.max(
        5000,
        parseDurationMs(resetTok),
        parseDurationMs(resetReq)
      );
      state.cooldownUntil = now + Math.min(cooldownMs, 60_000 * 15);
    }
  } else if (status === 429) {
    state.cooldownUntil = now + 30_000;
  }

  saveState();
}

export function getQuotaSnapshot() {
  pruneMinuteWindows(Date.now());
  return {
    date: state.date,
    dailyRequests: state.dailyRequests,
    dailyTokens: state.dailyTokens,
    byFeature: { ...state.byFeature },
    budgets: readBudgets(),
    limits: getLimits(),
    providerRemainingRequests: state.providerRemainingRequests,
    providerRemainingTokens: state.providerRemainingTokens,
    providerResetRequests: state.providerResetRequests,
    providerResetTokens: state.providerResetTokens,
    cooldownActive: state.cooldownUntil > Date.now(),
  };
}

export function configureQuotaForTests({ persist = false, filePath = null } = {}) {
  persistEnabled = persist;
  if (filePath) statePath = filePath;
  state = freshState();
}

export function resetQuotaState() {
  state = freshState();
  saveState();
}
