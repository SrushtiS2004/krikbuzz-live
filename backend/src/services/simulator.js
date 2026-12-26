import { simulateNextBall } from './matchService.js';

const DEFAULT_INTERVAL_MS = 2500;
let timerId = null;
let isTickRunning = false;

export function startSimulator(matchId = 'demo') {
  if (timerId) return;

  const intervalMs = Number(process.env.SIMULATOR_INTERVAL_MS) || DEFAULT_INTERVAL_MS;

  timerId = setInterval(async () => {
    if (isTickRunning) return;
    isTickRunning = true;

    try {
      await simulateNextBall(matchId);
    } catch (err) {
      console.error(`Simulator tick error for match "${matchId}":`, err.message);
    } finally {
      isTickRunning = false;
    }
  }, intervalMs);

  console.log(
    `Match simulator started for "${matchId}" (interval: ${intervalMs}ms)`
  );
}

export function stopSimulator() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
    console.log('Match simulator stopped');
  }
}
