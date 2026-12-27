import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  configureQuotaForTests,
  getQuotaSnapshot,
  recordQuotaOutcome,
  resetQuotaState,
  tryReserveQuota,
} from '../src/services/aiQuotaManager.js';
import {
  callLlm,
  generateBallCommentaryNow,
  moderateChatMessage,
  shouldUseAiForBall,
  validateCommentaryFactConsistency,
} from '../src/services/aiService.js';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
  configureQuotaForTests({ persist: false });
  resetQuotaState();
  delete process.env.REDIS_URL;
  delete process.env.AI_BUDGET_COMMENTARY;
  delete process.env.AI_BUDGET_ASK;
  delete process.env.AI_BUDGET_RESERVE;
  process.env.AI_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'mock-key-for-unit-tests';
  process.env.AI_MODEL = 'openai/gpt-oss-20b';
  process.env.AI_AUTO_COMMENTARY = 'true';
  process.env.AI_COMMENTARY_MODE = 'selective';
});

describe('Phase 15.2: Quota-Aware AI Integration (Mocked Provider Tests)', () => {
  it('enforces per-feature budgets and reserves capacity for user-facing requests', () => {
    process.env.AI_BUDGET_COMMENTARY = '2';
    process.env.AI_BUDGET_ASK = '1';
    process.env.AI_BUDGET_RESERVE = '1';

    assert.equal(tryReserveQuota('commentary', 100).allowed, true);
    assert.equal(tryReserveQuota('commentary', 100).allowed, true);
    // Commentary cannot dip into reserve
    assert.equal(tryReserveQuota('commentary', 100).allowed, false);

    // Ask uses its own budget then can dip into reserve
    assert.equal(tryReserveQuota('ask', 100).allowed, true);
    assert.equal(tryReserveQuota('ask', 100).allowed, true);
    assert.equal(tryReserveQuota('ask', 100).allowed, false);

    const snap = getQuotaSnapshot();
    assert.equal(snap.dailyRequests, 4);
    assert.equal(snap.byFeature.reserve, 1);
  });

  it('activates cooldown on HTTP 429 and reads provider rate-limit headers', () => {
    const headers = new Headers({
      'x-ratelimit-remaining-requests': '0',
      'x-ratelimit-remaining-tokens': '500',
      'x-ratelimit-reset-requests': '10s',
    });
    recordQuotaOutcome({ estimatedTokens: 100, headers, status: 429 });

    const snap = getQuotaSnapshot();
    assert.equal(snap.providerRemainingRequests, 0);
    assert.equal(snap.cooldownActive, true);
    assert.equal(tryReserveQuota('ask', 100).allowed, false);
  });

  it('sends reasoning_effort="low" and max_completion_tokens for openai/gpt-oss-20b and rejects empty content', async () => {
    let capturedBody = null;
    globalThis.fetch = async (_url, opts) => {
      capturedBody = JSON.parse(opts.body);
      return new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-20b',
          choices: [{ message: { content: '' }, finish_reason: 'length' }],
          usage: { total_tokens: 60 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await callLlm({
      feature: 'commentary',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxCompletionTokens: 512,
    });

    assert.equal(capturedBody.reasoning_effort, 'low');
    assert.equal(capturedBody.max_completion_tokens, 512);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'empty_output');
  });

  it('validates commentary factual consistency and supports selective/disabled/all modes', () => {
    const dotBall = { isWicket: false, runs: 0 };
    const fourBall = { isWicket: false, runs: 4 };
    const wicketBall = { isWicket: true, runs: 0 };

    assert.equal(shouldUseAiForBall(dotBall, { legalBalls: 1 }, 'disabled'), false);
    assert.equal(shouldUseAiForBall(dotBall, { legalBalls: 1 }, 'selective'), false);
    assert.equal(shouldUseAiForBall(fourBall, { legalBalls: 1 }, 'selective'), true);
    assert.equal(shouldUseAiForBall(wicketBall, { legalBalls: 1 }, 'selective'), true);
    assert.equal(shouldUseAiForBall(dotBall, { legalBalls: 6 }, 'selective'), true);
    assert.equal(shouldUseAiForBall(dotBall, { legalBalls: 1 }, 'all'), true);

    assert.equal(validateCommentaryFactConsistency('Wicket! Batter is dismissed.', dotBall), false);
    assert.equal(validateCommentaryFactConsistency('What a huge six!', fourBall), false);
    assert.equal(validateCommentaryFactConsistency('Four runs scored by Rohit.', fourBall), true);
  });

  it('falls back safely when commentary LLM output contradicts ball facts', async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-20b',
          choices: [{ message: { content: 'Massive six over the roof!' }, finish_reason: 'stop' }],
          usage: { total_tokens: 180 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const out = await generateBallCommentaryNow({
      matchId: 'demo',
      ball: {
        over: 1,
        ballInOver: 1,
        runs: 4,
        extras: 0,
        extraType: 'NONE',
        isWicket: false,
        batsman: { name: 'Rohit Sharma' },
        bowler: { name: 'Pat Cummins' },
      },
      scoreboard: { battingTeam: 'IND', runs: 4, wickets: 0, overs: '0.1', legalBalls: 1 },
      forceAi: true,
    });

    assert.equal(out.source, 'fallback');
    assert.match(out.commentary, /Four runs/i);
  });

  it('parses structured AI moderation JSON and fails closed on malformed output', async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"decision":"BLOCK","reason":"Harassment"}' }, finish_reason: 'stop' }],
          usage: { total_tokens: 120 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const blocked = await moderateChatMessage('You are awful and should leave forever');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.mode, 'ai');

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'maybe allow' }, finish_reason: 'stop' }],
          usage: { total_tokens: 100 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const malformed = await moderateChatMessage('Nice bowling');
    assert.equal(malformed.allowed, false);
    assert.equal(malformed.mode, 'error');
  });

  it('handles provider timeout gracefully without throwing', async () => {
    globalThis.fetch = async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };

    const res = await callLlm({
      feature: 'ask',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      maxCompletionTokens: 768,
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'timeout');
  });
});
