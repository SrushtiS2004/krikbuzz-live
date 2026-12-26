import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { fetchCurrentUser, loginUser, signupUser } from '../api/auth';

const STORAGE_KEY = 'krikbuzz_auth_session';

const AuthContext = createContext(null);

function readStoredSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.token && parsed?.user) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const initialSession = readStoredSession();
  const [token, setToken] = useState(initialSession?.token || null);
  const [user, setUser] = useState(initialSession?.user || null);
  const [isCheckingSession, setIsCheckingSession] = useState(
    Boolean(initialSession?.token)
  );

  const persistSession = useCallback((nextToken, nextUser) => {
    setToken(nextToken);
    setUser(nextUser);
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ token: nextToken, user: nextUser })
    );
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  useEffect(() => {
    if (!token) {
      setIsCheckingSession(false);
      return;
    }

    const controller = new AbortController();
    fetchCurrentUser(token, controller.signal)
      .then((data) => {
        if (data?.user) {
          persistSession(token, data.user);
        }
      })
      .catch((err) => {
        if (err.name === 'AbortError') return;
        logout();
      })
      .finally(() => {
        setIsCheckingSession(false);
      });

    return () => controller.abort();
  }, [token, persistSession, logout]);

  const login = useCallback(
    async (credentials) => {
      const data = await loginUser(credentials);
      persistSession(data.token, data.user);
      return data;
    },
    [persistSession]
  );

  const signup = useCallback(
    async (details) => {
      const data = await signupUser(details);
      persistSession(data.token, data.user);
      return data;
    },
    [persistSession]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: Boolean(token && user),
        isCheckingSession,
        login,
        signup,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
