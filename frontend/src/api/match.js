const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';

async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...options.headers,
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return data;
}

export function fetchMatch(matchId = 'demo') {
  return requestJson(`/api/matches/${encodeURIComponent(matchId)}`);
}

export function fetchBallsSince(matchId = 'demo', since = 0) {
  return requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`
  );
}

export function fetchLeaderboard(matchId = 'demo') {
  return requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
  );
}

export function fetchMyPredictions(matchId = 'demo', token) {
  return requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
    { token }
  );
}

export function submitPrediction(matchId = 'demo', token, payload) {
  return requestJson(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    {
      method: 'POST',
      token,
      body: JSON.stringify(payload),
    }
  );
}

export function fetchChatHistory(matchId = 'demo') {
  return requestJson(`/api/matches/${encodeURIComponent(matchId)}/chat`);
}

export function sendChatMessage(matchId = 'demo', token, text) {
  return requestJson(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
    method: 'POST',
    token,
    body: JSON.stringify({ text }),
  });
}

export function askMatch(matchId = 'demo', question) {
  return requestJson(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
}

export function simulateBall(matchId = 'demo', token, outcome) {
  return requestJson(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
    method: 'POST',
    token,
    body: JSON.stringify(outcome ? { outcome } : {}),
  });
}
