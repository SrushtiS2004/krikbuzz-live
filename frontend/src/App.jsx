import { useCallback, useEffect, useState } from 'react';
import { fetchHealthStatus } from './api/health';

export default function App() {
  const [status, setStatus] = useState('loading'); // 'loading' | 'connected' | 'error'
  const [errorMessage, setErrorMessage] = useState('');
  const [lastChecked, setLastChecked] = useState(null);

  const checkBackend = useCallback(async (signal) => {
    setStatus('loading');
    setErrorMessage('');

    try {
      await fetchHealthStatus(signal);
      setStatus('connected');
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err) {
      if (err.name === 'AbortError') return;
      setStatus('error');
      setErrorMessage(
        err.message || 'Unable to reach the Krikbuzz Live backend server.'
      );
      setLastChecked(new Date().toLocaleTimeString());
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkBackend(controller.signal);
    return () => controller.abort();
  }, [checkBackend]);

  return (
    <div className="page">
      <header className="header">
        <div className="header-inner">
          <div className="brand">
            <span className="brand-badge" aria-hidden="true">
              KL
            </span>
            <div>
              <h1 className="brand-title">Krikbuzz Live</h1>
              <p className="brand-subtitle">Real-Time Cricket Match Centre</p>
            </div>
          </div>

          <div className="phase-pill">Phase 1 · Foundation</div>
        </div>
      </header>

      <main className="main">
        <section className="hero-card" aria-labelledby="welcome-heading">
          <h2 id="welcome-heading" className="hero-title">
            Match Centre Foundation Ready
          </h2>
          <p className="hero-description">
            Mobile-first live cricket experience with real-time ball-by-ball
            updates, predictions, fan chat, and AI commentary coming in upcoming
            phases.
          </p>

          <div
            className={`status-panel status-${status}`}
            role="status"
            aria-live="polite"
          >
            <div className="status-header">
              <span className="status-dot" aria-hidden="true" />
              <span className="status-label">
                {status === 'loading' && 'Checking backend connection...'}
                {status === 'connected' && 'Backend Connected'}
                {status === 'error' && 'Backend Unavailable'}
              </span>
            </div>

            {status === 'loading' && (
              <p className="status-detail">
                Contacting <code>/api/health</code>...
              </p>
            )}

            {status === 'connected' && (
              <p className="status-detail">
                API health check returned <code>{`{"status":"ok"}`}</code>
                {lastChecked ? ` · Last checked at ${lastChecked}` : ''}
              </p>
            )}

            {status === 'error' && (
              <p className="status-detail">
                {errorMessage}
                {lastChecked ? ` · Last checked at ${lastChecked}` : ''}
              </p>
            )}

            <div className="status-actions">
              <button
                type="button"
                className="retry-button"
                onClick={() => checkBackend()}
                disabled={status === 'loading'}
              >
                {status === 'loading' ? 'Checking...' : 'Re-check Status'}
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
