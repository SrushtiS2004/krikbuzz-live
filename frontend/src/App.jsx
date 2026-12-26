import { useCallback, useEffect, useState } from 'react';
import { fetchHealthStatus } from './api/health';
import AuthForm from './components/AuthForm';
import DashboardPlaceholder from './components/DashboardPlaceholder';
import { useAuth } from './context/AuthContext';

export default function App() {
  const { user, isAuthenticated, isCheckingSession, logout } = useAuth();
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

          <div className="header-right">
            {isAuthenticated && user && (
              <div className="user-chip">
                <span>{user.name}</span>
                <span className="user-chip-role">{user.role}</span>
              </div>
            )}
            <div className="phase-pill">Phase 3 · Auth</div>
          </div>
        </div>
      </header>

      <main className="main">
        <div className="stack">
          <section className="card" aria-label="Backend connection status">
            <div
              className={`status-panel status-${status}`}
              role="status"
              aria-live="polite"
            >
              <div className="status-row">
                <div>
                  <div className="status-header">
                    <span className="status-dot" aria-hidden="true" />
                    <span className="status-label">
                      {status === 'loading' && 'Checking backend connection...'}
                      {status === 'connected' && 'Backend Connected'}
                      {status === 'error' && 'Backend Unavailable'}
                    </span>
                  </div>
                  <p className="status-detail">
                    {status === 'loading' && (
                      <>
                        Contacting <code>/api/health</code>...
                      </>
                    )}
                    {status === 'connected' && (
                      <>
                        API health check returned <code>{`{"status":"ok"}`}</code>
                        {lastChecked ? ` · Last checked at ${lastChecked}` : ''}
                      </>
                    )}
                    {status === 'error' && (
                      <>
                        {errorMessage}
                        {lastChecked ? ` · Last checked at ${lastChecked}` : ''}
                      </>
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => checkBackend()}
                  disabled={status === 'loading'}
                >
                  {status === 'loading' ? 'Checking...' : 'Re-check'}
                </button>
              </div>
            </div>
          </section>

          {isCheckingSession ? (
            <section className="card" aria-busy="true">
              <p className="card-subtitle">Restoring your session...</p>
            </section>
          ) : isAuthenticated && user ? (
            <DashboardPlaceholder user={user} onLogout={logout} />
          ) : (
            <AuthForm />
          )}
        </div>
      </main>
    </div>
  );
}
