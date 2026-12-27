import { useCallback, useEffect, useState } from 'react';
import { fetchHealthStatus } from './api/health';
import AuthForm from './components/AuthForm';
import MatchCentre from './components/MatchCentre';
import { useAuth } from './context/AuthContext';

export default function App() {
  const { user, token, isAuthenticated, isCheckingSession, logout } = useAuth();
  const [status, setStatus] = useState('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [lastChecked, setLastChecked] = useState(null);
  const [showAuthModal, setShowAuthModal] = useState(false);

  const checkBackend = useCallback(async (signal, { silent = false } = {}) => {
    if (!silent) {
      setStatus('loading');
      setErrorMessage('');
    }

    try {
      await fetchHealthStatus(signal);
      setStatus('connected');
      setErrorMessage('');
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err) {
      if (err.name === 'AbortError' && signal?.aborted) return;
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

  // Keep REST API status accurate over time: retry quickly when down, poll gently when OK
  useEffect(() => {
    const delayMs = status === 'error' ? 3000 : 10000;
    const timer = setInterval(() => {
      checkBackend(undefined, { silent: true });
    }, delayMs);
    return () => clearInterval(timer);
  }, [status, checkBackend]);

  useEffect(() => {
    if (isAuthenticated) {
      setShowAuthModal(false);
    }
  }, [isAuthenticated]);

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
            <span
              className={`health-dot-pill status-${status}`}
              role="button"
              tabIndex={0}
              onClick={() => checkBackend()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') checkBackend();
              }}
              style={{ cursor: 'pointer' }}
              title={
                status === 'connected'
                  ? `API connected (${lastChecked}) · Click to re-check`
                  : `${errorMessage || 'Checking API'} · Click to retry`
              }
            >
              <span className="status-dot" aria-hidden="true" />
              {status === 'connected'
                ? 'API OK'
                : status === 'loading'
                  ? 'API...'
                  : 'API Down'}
            </span>

            {isAuthenticated && user ? (
              <>
                <div className="user-chip">
                  <span>{user.name}</span>
                  <span className="user-chip-role">{user.role}</span>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={logout}
                >
                  Log Out
                </button>
              </>
            ) : (
              <button
                type="button"
                className="primary-button btn-sm"
                onClick={() => setShowAuthModal((v) => !v)}
              >
                {showAuthModal ? 'Back to Match' : 'Log In / Sign Up'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="main">
        <div className="stack">
          {isCheckingSession ? (
            <section className="card" aria-busy="true">
              <p className="card-subtitle">Restoring your session...</p>
            </section>
          ) : showAuthModal && !isAuthenticated ? (
            <AuthForm />
          ) : (
            <MatchCentre
              matchId="demo"
              user={user}
              token={token}
              isAuthenticated={isAuthenticated}
              onOpenAuth={() => setShowAuthModal(true)}
            />
          )}
        </div>
      </main>
    </div>
  );
}
