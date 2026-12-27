import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  askMatch,
  fetchChatHistory,
  fetchLeaderboard,
  fetchMatch,
  fetchMyPredictions,
  sendChatMessage,
  simulateBall,
  submitPrediction,
} from '../api/match';
import {
  fetchVapidPublicKey,
  subscribeToPush,
  unsubscribeFromPush,
  urlBase64ToUint8Array,
} from '../api/push';
import { useMatchSocket } from '../hooks/useMatchSocket';

function formatBallBadge(ball) {
  if (ball.isWicket) return { label: 'W', cls: 'pill-wicket' };
  if (ball.extraType === 'WIDE')
    return { label: `${ball.extras}Wd`, cls: 'pill-extra' };
  if (ball.extraType === 'NO_BALL')
    return { label: `${ball.runs + ball.extras}Nb`, cls: 'pill-extra' };
  if (ball.runs === 6) return { label: '6', cls: 'pill-six' };
  if (ball.runs === 4) return { label: '4', cls: 'pill-four' };
  if (ball.runs === 0) return { label: '0', cls: 'pill-dot' };
  return { label: String(ball.runs), cls: 'pill-run' };
}

function getInitials(name = 'F') {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

export default function MatchCentre({
  matchId = 'demo',
  user,
  token,
  isAuthenticated,
  onOpenAuth,
}) {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [mainTab, setMainTab] = useState('commentary'); // 'commentary' | 'scorecard' | 'ask'
  const [sideTab, setSideTab] = useState('predict'); // 'predict' | 'chat' (mobile switcher)

  // Prediction form state
  const [predBucket, setPredBucket] = useState('6-10');
  const [predOver, setPredOver] = useState(2);
  const [predStatus, setPredStatus] = useState({ type: '', text: '' });
  const [predSubmitting, setPredSubmitting] = useState(false);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatStatus, setChatStatus] = useState({ type: '', text: '' });
  const [chatSending, setChatSending] = useState(false);
  const chatEndRef = useRef(null);

  // Ask the Match state
  const [question, setQuestion] = useState('');
  const [askHistory, setAskHistory] = useState([]);
  const [askError, setAskError] = useState('');
  const [askLoading, setAskLoading] = useState(false);

  // Admin simulate state
  const [simLoading, setSimLoading] = useState(false);

  // Bonus 1: Web Push state
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNote, setPushNote] = useState('');

  // Bonus 2: Offline PWA state
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [offlineSavedAt, setOfflineSavedAt] = useState(null);
  const [installPrompt, setInstallPrompt] = useState(null);

  // Bonus 3: Voice Ask state
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [speakingId, setSpeakingId] = useState(null);
  const recognitionRef = useRef(null);

  const offlineCacheKey = `krikbuzz_offline_match_${matchId}`;

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    const onBeforeInstall = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
    };
  }, []);

  // Authoritative sequence guard so stale REST/replayed events cannot overwrite newer state
  const latestSeqRef = useRef(0);
  const activeInningsIdRef = useRef(null);
  const activeCycleIdRef = useRef(null);

  const applyAuthoritativeMatch = useCallback((incomingMatch, { replaceBalls = false } = {}) => {
    if (!incomingMatch) return;
    const incomingSeq = incomingMatch.lastBallSeq || 0;
    if (incomingSeq < latestSeqRef.current) {
      return;
    }

    const cycleChanged =
      activeCycleIdRef.current &&
      incomingMatch.activeCycleId &&
      incomingMatch.activeCycleId !== activeCycleIdRef.current;
    const inningsChanged =
      activeInningsIdRef.current &&
      incomingMatch.currentInnings?.id &&
      incomingMatch.currentInnings.id !== activeInningsIdRef.current;

    latestSeqRef.current = incomingSeq;
    activeCycleIdRef.current = incomingMatch.activeCycleId || null;
    activeInningsIdRef.current = incomingMatch.currentInnings?.id || null;

    setMatch(incomingMatch);
    if (replaceBalls || cycleChanged || inningsChanged) {
      setBalls(incomingMatch.recentBalls || []);
    }

    // Cache public match snapshot only (never auth tokens or private data)
    try {
      const savedAt = new Date().toLocaleTimeString();
      localStorage.setItem(
        offlineCacheKey,
        JSON.stringify({ match: incomingMatch, savedAt })
      );
      setOfflineSavedAt(savedAt);
    } catch {
      // Ignore storage quota errors
    }
  }, [offlineCacheKey]);

  const loadMatchData = useCallback(async () => {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        fetchMatch(matchId),
        fetchLeaderboard(matchId),
        fetchChatHistory(matchId),
      ]);
      applyAuthoritativeMatch(matchRes.match, { replaceBalls: true });
      setLeaderboard(lbRes.leaderboard || []);
      setChatMessages(chatRes.messages || []);
      setLoadError('');
    } catch (err) {
      try {
        const cached = JSON.parse(localStorage.getItem(offlineCacheKey) || 'null');
        if (cached?.match) {
          setMatch(cached.match);
          setBalls(cached.match.recentBalls || []);
          setOfflineSavedAt(cached.savedAt || null);
          setLoadError('');
          return;
        }
      } catch {
        // Ignore parse failure
      }
      setLoadError(err.message || 'Failed to load match data.');
    } finally {
      setLoading(false);
    }
  }, [matchId, applyAuthoritativeMatch, offlineCacheKey]);

  // Refresh authoritative data automatically when connectivity returns
  useEffect(() => {
    if (!isOffline) {
      loadMatchData();
    }
  }, [isOffline, loadMatchData]);

  useEffect(() => {
    loadMatchData();
  }, [loadMatchData]);

  useEffect(() => {
    if (!isAuthenticated || !token) {
      setMyPredictions([]);
      return;
    }
    fetchMyPredictions(matchId, token)
      .then((res) => setMyPredictions(res.predictions || []))
      .catch(() => {});
  }, [matchId, isAuthenticated, token]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [chatMessages.length]);

  const refreshAuthoritativeMatch = useCallback(() => {
    fetchMatch(matchId)
      .then((res) => applyAuthoritativeMatch(res.match))
      .catch(() => {});
  }, [matchId, applyAuthoritativeMatch]);

  const handleWsBall = useCallback(
    (ballMsg) => {
      if (typeof ballMsg?.seq !== 'number') return;

      // Ignore historical/replayed deliveries older than our authoritative state
      if (ballMsg.seq <= latestSeqRef.current) {
        return;
      }

      const cycleChanged =
        activeCycleIdRef.current &&
        ballMsg.matchCycleId &&
        ballMsg.matchCycleId !== activeCycleIdRef.current;
      const inningsChanged =
        activeInningsIdRef.current &&
        ballMsg.inningsId &&
        ballMsg.inningsId !== activeInningsIdRef.current;

      latestSeqRef.current = ballMsg.seq;

      if (cycleChanged || inningsChanged) {
        // New innings or match cycle started: fetch full authoritative state
        activeCycleIdRef.current = ballMsg.matchCycleId || activeCycleIdRef.current;
        activeInningsIdRef.current = ballMsg.inningsId || activeInningsIdRef.current;
        refreshAuthoritativeMatch();
        if (isAuthenticated && token) {
          fetchMyPredictions(matchId, token)
            .then((res) => setMyPredictions(res.predictions || []))
            .catch(() => {});
        }
        return;
      }

      setBalls((prev) => {
        if (prev.some((b) => b.seq === ballMsg.seq)) return prev;
        // Only keep balls belonging to the current innings
        const filtered = ballMsg.inningsId
          ? prev.filter((b) => b.inningsId === ballMsg.inningsId)
          : prev;
        return [ballMsg, ...filtered].slice(0, 40);
      });

      if (ballMsg.scoreboard) {
        setMatch((prev) => {
          if (!prev) return prev;
          if (ballMsg.seq < (prev.lastBallSeq || 0)) return prev;

          const updatedSummary = {
            battingTeam: ballMsg.scoreboard.battingTeam,
            runs: ballMsg.scoreboard.runs,
            wickets: ballMsg.scoreboard.wickets,
            overs: ballMsg.scoreboard.overs,
            status: ballMsg.scoreboard.status,
          };

          return {
            ...prev,
            lastBallSeq: ballMsg.seq,
            target:
              ballMsg.scoreboard.target !== undefined
                ? ballMsg.scoreboard.target
                : prev.target,
            requiredRunRate:
              ballMsg.scoreboard.requiredRunRate !== undefined
                ? ballMsg.scoreboard.requiredRunRate
                : prev.requiredRunRate,
            currentInnings: {
              ...prev.currentInnings,
              ...ballMsg.scoreboard,
            },
            innings1Summary:
              ballMsg.scoreboard.inningsNumber === 1
                ? updatedSummary
                : prev.innings1Summary,
            innings2Summary:
              ballMsg.scoreboard.inningsNumber === 2
                ? updatedSummary
                : prev.innings2Summary,
          };
        });
      }

      // Refresh full batting/bowling stats and transitions on wicket, over end, or innings completion
      if (
        ballMsg.isWicket ||
        (ballMsg.scoreboard &&
          (ballMsg.scoreboard.legalBalls % 6 === 0 ||
            ballMsg.scoreboard.status === 'COMPLETED'))
      ) {
        refreshAuthoritativeMatch();
        if (isAuthenticated && token) {
          fetchMyPredictions(matchId, token)
            .then((res) => setMyPredictions(res.predictions || []))
            .catch(() => {});
        }
      }
    },
    [matchId, isAuthenticated, token, refreshAuthoritativeMatch]
  );

  const handleWsCommentary = useCallback((msg) => {
    setBalls((prev) =>
      prev.map((b) =>
        b.seq === msg.seq
          ? { ...b, commentary: msg.commentary, commentarySource: msg.source }
          : b
      )
    );
  }, []);

  const handleWsLeaderboard = useCallback(
    (msg) => {
      if (Array.isArray(msg.leaderboard)) {
        setLeaderboard(msg.leaderboard);
      }
      if (isAuthenticated && token) {
        fetchMyPredictions(matchId, token)
          .then((res) => setMyPredictions(res.predictions || []))
          .catch(() => {});
      }
    },
    [matchId, isAuthenticated, token]
  );

  const handleWsChat = useCallback((msg) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg].slice(-60);
    });
  }, []);

  const initialSeq = match?.lastBallSeq || 0;
  const { connectionState, lastSeq } = useMatchSocket({
    matchId,
    initialSeq,
    onBall: handleWsBall,
    onCommentary: handleWsCommentary,
    onLeaderboard: handleWsLeaderboard,
    onChat: handleWsChat,
  });

  const nextAvailableOver = useMemo(() => {
    if (!match?.currentInnings) return 2;
    return Math.min(
      match.oversPerInnings,
      Math.floor(match.currentInnings.legalBalls / 6) + 2
    );
  }, [match]);

  const hasUnlockedOver = useMemo(() => {
    if (!match?.currentInnings) return false;
    const currentStartedOver =
      Math.floor(match.currentInnings.legalBalls / 6) + 1;
    return currentStartedOver < match.oversPerInnings;
  }, [match]);

  // Keep prediction target synchronized and reset on innings/cycle transitions
  const lastPredInningsKeyRef = useRef(null);
  useEffect(() => {
    if (!match?.currentInnings) return;
    const inningsKey = `${match.activeCycleId || match.currentCycleNumber}:${match.currentInningsNumber}`;
    const inningsChanged =
      lastPredInningsKeyRef.current !== null &&
      lastPredInningsKeyRef.current !== inningsKey;
    lastPredInningsKeyRef.current = inningsKey;

    setPredOver((prev) => {
      if (inningsChanged) {
        return nextAvailableOver;
      }
      const numericPrev = Number(prev);
      if (
        !Number.isInteger(numericPrev) ||
        numericPrev < nextAvailableOver ||
        numericPrev > match.oversPerInnings
      ) {
        return nextAvailableOver;
      }
      return prev;
    });
  }, [
    nextAvailableOver,
    match?.oversPerInnings,
    match?.currentInningsNumber,
    match?.currentCycleNumber,
    match?.activeCycleId,
  ]);

  const handlePredictionSubmit = async (e) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    setPredStatus({ type: '', text: '' });
    setPredSubmitting(true);
    try {
      const res = await submitPrediction(matchId, token, {
        innings: match.currentInningsNumber,
        over: Number(predOver),
        bucket: predBucket,
      });
      setPredStatus({
        type: 'success',
        text: `Locked in Over ${res.prediction.over}: ${res.prediction.bucket} runs`,
      });
      setMyPredictions((prev) => [res.prediction, ...prev]);
    } catch (err) {
      setPredStatus({ type: 'error', text: err.message });
    } finally {
      setPredSubmitting(false);
    }
  };

  const handleChatSubmit = async (e) => {
    e.preventDefault();
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    setChatStatus({ type: '', text: '' });
    setChatSending(true);
    try {
      await sendChatMessage(matchId, token, trimmed);
      setChatInput('');
    } catch (err) {
      setChatStatus({ type: 'error', text: err.message });
    } finally {
      setChatSending(false);
    }
  };

  const handleAskSubmit = async (e, presetText) => {
    if (e) e.preventDefault();
    const trimmed = (presetText ?? question).trim();
    if (!trimmed) return;
    setAskError('');
    setAskLoading(true);
    try {
      const res = await askMatch(matchId, trimmed);
      setAskHistory((prev) => [
        { q: trimmed, a: res.answer, source: res.source, id: Date.now() },
        ...prev,
      ]);
      if (!presetText) setQuestion('');
    } catch (err) {
      setAskError(err.message);
    } finally {
      setAskLoading(false);
    }
  };

  const handleAdminSimulate = async () => {
    if (!token) return;
    setSimLoading(true);
    try {
      const res = await simulateBall(matchId, token);
      applyAuthoritativeMatch(res.match);
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setSimLoading(false);
    }
  };

  const handleToggleWicketAlerts = async () => {
    setPushNote('');
    if (!isAuthenticated) {
      onOpenAuth?.();
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setPushNote('Push alerts are not supported in this browser.');
      return;
    }

    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();

      if (pushSubscribed && existing) {
        await unsubscribeFromPush(token, existing.endpoint);
        await existing.unsubscribe();
        setPushSubscribed(false);
        setPushNote('Wicket alerts disabled.');
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushNote('Notification permission denied.');
        return;
      }

      const vapidPublicKey = await fetchVapidPublicKey();
      const sub =
        existing ||
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        }));
      await subscribeToPush(token, matchId, sub.toJSON());
      setPushSubscribed(true);
      setPushNote('Wicket alerts enabled!');
    } catch (err) {
      setPushNote(err.message || 'Could not update wicket alerts.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    setInstallPrompt(null);
  };

  const handleToggleVoice = () => {
    setVoiceError('');
    const SpeechRec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceError('Speech recognition is not supported in this browser.');
      return;
    }

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    try {
      const recognition = new SpeechRec();
      recognition.lang = 'en-IN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        if (transcript) setQuestion(transcript);
      };
      recognition.onerror = (event) => {
        setVoiceError(
          event.error === 'not-allowed'
            ? 'Microphone permission denied.'
            : `Voice error: ${event.error}`
        );
        setIsListening(false);
      };
      recognition.onend = () => setIsListening(false);
      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch (err) {
      setVoiceError(err.message || 'Unable to start voice input.');
      setIsListening(false);
    }
  };

  const handleSpeakToggle = (item) => {
    if (!('speechSynthesis' in window)) {
      setVoiceError('Text-to-speech is not supported in this browser.');
      return;
    }
    if (speakingId === item.id) {
      window.speechSynthesis.cancel();
      setSpeakingId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(item.a);
    utterance.onend = () => setSpeakingId(null);
    utterance.onerror = () => setSpeakingId(null);
    setSpeakingId(item.id);
    window.speechSynthesis.speak(utterance);
  };

  if (loading) {
    return (
      <section className="card loading-card" aria-busy="true">
        <div className="spinner" aria-hidden="true" />
        <p className="card-subtitle">Loading live match centre...</p>
      </section>
    );
  }

  if (loadError && !match) {
    return (
      <section className="card">
        <div className="alert alert-error" role="alert">
          {loadError}
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={loadMatchData}
          style={{ marginTop: '0.75rem' }}
        >
          Retry Connection
        </button>
      </section>
    );
  }

  const ci = match?.currentInnings;
  const inn1 =
    ci?.inningsNumber === 1
      ? ci
      : match?.innings1Summary;
  const inn2 =
    ci?.inningsNumber === 2
      ? ci
      : match?.innings2Summary;
  const runsNeeded =
    match?.target != null && ci ? Math.max(0, match.target - ci.runs) : null;

  return (
    <div className="mc-wrapper">
      {/* Hero Broadcast Scoreboard */}
      <section className="hero-scoreboard" aria-label="Live scoreboard">
        <div className="hero-top-bar">
          <div className="hero-badges">
            {isOffline ? (
              <span className="meta-pill">
                OFFLINE{offlineSavedAt ? ` · Saved ${offlineSavedAt}` : ''}
              </span>
            ) : (
              <span className="live-badge">
                <span className="live-dot" aria-hidden="true" />
                LIVE
              </span>
            )}
            <span className="meta-pill">
              Cycle {match.currentCycleNumber} · Innings{' '}
              {match.currentInningsNumber}
            </span>
            <span className="meta-pill">{match.oversPerInnings} Overs</span>
          </div>

          <div className="hero-actions">
            {installPrompt && (
              <button
                type="button"
                className="secondary-button btn-sm"
                onClick={handleInstallApp}
              >
                Install App
              </button>
            )}
            <button
              type="button"
              className="secondary-button btn-sm"
              onClick={handleToggleWicketAlerts}
              disabled={pushBusy || isOffline}
              title={pushNote || 'Enable wicket push notifications'}
            >
              {pushBusy
                ? '...'
                : pushSubscribed
                  ? 'Alerts On'
                  : 'Enable Wicket Alerts'}
            </button>
            <span
              className={`ws-badge ws-${isOffline ? 'reconnecting' : connectionState}`}
              title="Real-time WebSocket stream status"
            >
              <span className="status-dot" aria-hidden="true" />
              {isOffline
                ? `Offline · #${lastSeq}`
                : connectionState === 'connected'
                  ? `Live Sync · #${lastSeq}`
                  : `${connectionState} · #${lastSeq}`}
            </span>
            {user?.role === 'ADMIN' && (
              <button
                type="button"
                className="admin-sim-btn"
                onClick={handleAdminSimulate}
                disabled={simLoading}
              >
                {simLoading ? 'Simulating...' : '+ Simulate Ball'}
              </button>
            )}
          </div>
        </div>

        {pushNote && (
          <p className="prev-result-line" role="status">
            {pushNote}
          </p>
        )}

        <div className="hero-match-grid">
          <div className="teams-score-block">
            <h2 className="hero-match-title">{match.title}</h2>

            <div className="team-rows">
              <div
                className={`team-row ${
                  ci?.battingTeam === match.teamAShort ? 'is-batting' : ''
                }`}
              >
                <div className="team-identity">
                  <span className="team-code-badge team-a">
                    {match.teamAShort}
                  </span>
                  <span className="team-name">{match.teamA}</span>
                  {ci?.battingTeam === match.teamAShort && (
                    <span className="bat-indicator" title="Currently batting">
                      BAT
                    </span>
                  )}
                </div>
                <div className="team-score tabular">
                  {inn1 && inn1.battingTeam === match.teamAShort ? (
                    <>
                      <strong>
                        {inn1.runs}/{inn1.wickets}
                      </strong>
                      <span className="team-overs"> ({inn1.overs})</span>
                    </>
                  ) : (
                    <span className="yet-to-bat">Yet to bat</span>
                  )}
                </div>
              </div>

              <div
                className={`team-row ${
                  ci?.battingTeam === match.teamBShort ? 'is-batting' : ''
                }`}
              >
                <div className="team-identity">
                  <span className="team-code-badge team-b">
                    {match.teamBShort}
                  </span>
                  <span className="team-name">{match.teamB}</span>
                  {ci?.battingTeam === match.teamBShort && (
                    <span className="bat-indicator" title="Currently batting">
                      BAT
                    </span>
                  )}
                </div>
                <div className="team-score tabular">
                  {inn2 && inn2.battingTeam === match.teamBShort ? (
                    <>
                      <strong>
                        {inn2.runs}/{inn2.wickets}
                      </strong>
                      <span className="team-overs"> ({inn2.overs})</span>
                    </>
                  ) : (
                    <span className="yet-to-bat">Yet to bat</span>
                  )}
                </div>
              </div>
            </div>

            {runsNeeded != null && (
              <p className="chase-line">
                {ci?.battingTeam} need <strong>{runsNeeded}</strong> more runs to
                win (Target <strong>{match.target}</strong>)
              </p>
            )}
            {match.lastCompletedCycleResult && (
              <p className="prev-result-line">
                Last completed match:{' '}
                <strong>{match.lastCompletedCycleResult}</strong>
              </p>
            )}
          </div>

          {ci && (
            <div className="kpi-grid">
              <div className="kpi-box">
                <span className="kpi-label">Run Rate</span>
                <span className="kpi-value tabular">{ci.runRate}</span>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Overs</span>
                <span className="kpi-value tabular">{ci.overs}</span>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Target</span>
                <span className="kpi-value tabular">
                  {match.target != null ? match.target : '—'}
                </span>
              </div>
              <div className="kpi-box">
                <span className="kpi-label">Req. RR</span>
                <span className="kpi-value tabular">
                  {match.requiredRunRate != null ? match.requiredRunRate : '—'}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="recent-bar" aria-label="Recent deliveries">
          <span className="recent-label">Recent</span>
          <div className="recent-pills">
            {balls.slice(0, 12).map((b) => {
              const badge = formatBallBadge(b);
              return (
                <span
                  key={b.seq}
                  className={`ball-pill ${badge.cls}`}
                  title={`Seq #${b.seq} · Over ${b.over - 1}.${b.ballInOver}`}
                >
                  {badge.label}
                </span>
              );
            })}
            {balls.length === 0 && (
              <span className="empty-inline">Waiting for first delivery...</span>
            )}
          </div>
        </div>
      </section>

      {/* Main Two-Column Match Workspace */}
      <div className="workspace-grid">
        {/* LEFT: Commentary / Scorecard / Ask the Match */}
        <div className="workspace-main">
          <div className="segment-tabs" role="tablist" aria-label="Match views">
            {[
              { id: 'commentary', label: 'Ball-by-Ball' },
              { id: 'scorecard', label: 'Scorecard' },
              { id: 'ask', label: 'Ask the Match' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={mainTab === t.id}
                className={`segment-tab ${mainTab === t.id ? 'active' : ''}`}
                onClick={() => setMainTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {mainTab === 'commentary' && (
            <section className="card panel-card" aria-label="Ball-by-ball commentary">
              <div className="panel-head">
                <h3 className="panel-title">Live Commentary</h3>
                <span className="panel-meta tabular">{balls.length} recent balls</span>
              </div>

              <div className="commentary-list">
                {balls.map((b) => {
                  const badge = formatBallBadge(b);
                  return (
                    <article key={b.seq} className="comm-item">
                      <div className="comm-left">
                        <span className="comm-over tabular">
                          {b.over - 1}.{b.ballInOver}
                        </span>
                        <span className={`ball-pill ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="comm-body">
                        <div className="comm-header">
                          <span className="comm-matchup">
                            <strong>{b.bowler?.name}</strong> to{' '}
                            <strong>{b.batsman?.name}</strong>
                          </span>
                          <span className="comm-seq tabular">#{b.seq}</span>
                        </div>
                        <p className="comm-text">
                          {b.commentary || 'Generating commentary...'}
                        </p>
                        {b.commentarySource && (
                          <span
                            className={`comm-source ${
                              b.commentarySource === 'ai' ? 'is-ai' : ''
                            }`}
                          >
                            {b.commentarySource === 'ai'
                              ? 'AI Commentary'
                              : 'Factual Summary'}
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
                {balls.length === 0 && (
                  <div className="empty-state">
                    <p>No deliveries recorded yet in this match cycle.</p>
                  </div>
                )}
              </div>
            </section>
          )}

          {mainTab === 'scorecard' && (
            <section className="card panel-card" aria-label="Current innings scorecard">
              <div className="panel-head">
                <h3 className="panel-title">
                  {ci?.battingTeam || match.teamAShort} Batting
                </h3>
                <span className="panel-meta tabular">
                  {ci ? `${ci.runs}/${ci.wickets} (${ci.overs})` : ''}
                </span>
              </div>

              <div className="table-wrap">
                <table className="pro-table">
                  <thead>
                    <tr>
                      <th>Batter</th>
                      <th className="num">R</th>
                      <th className="num">B</th>
                      <th className="num">4s</th>
                      <th className="num">6s</th>
                      <th className="num">SR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {match.batting.map((b) => (
                      <tr key={b.playerId}>
                        <td>
                          <div className="player-name">{b.name}</div>
                          <div className="player-sub">
                            {b.isOut ? b.wicketType || 'Out' : 'Not out'}
                          </div>
                        </td>
                        <td className="num strong tabular">{b.runs}</td>
                        <td className="num tabular">{b.ballsFaced}</td>
                        <td className="num tabular">{b.fours}</td>
                        <td className="num tabular">{b.sixes}</td>
                        <td className="num tabular">{b.strikeRate}</td>
                      </tr>
                    ))}
                    {match.batting.length === 0 && (
                      <tr>
                        <td colSpan="6" className="empty-cell">
                          No batting stats recorded yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="panel-head" style={{ marginTop: '1.5rem' }}>
                <h3 className="panel-title">
                  {ci?.bowlingTeam || match.teamBShort} Bowling
                </h3>
              </div>

              <div className="table-wrap">
                <table className="pro-table">
                  <thead>
                    <tr>
                      <th>Bowler</th>
                      <th className="num">O</th>
                      <th className="num">R</th>
                      <th className="num">W</th>
                      <th className="num">Econ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {match.bowling.map((bw) => (
                      <tr key={bw.playerId}>
                        <td className="player-name">{bw.name}</td>
                        <td className="num tabular">{bw.overs}</td>
                        <td className="num tabular">{bw.runsConceded}</td>
                        <td className="num strong tabular">{bw.wickets}</td>
                        <td className="num tabular">{bw.economy}</td>
                      </tr>
                    ))}
                    {match.bowling.length === 0 && (
                      <tr>
                        <td colSpan="5" className="empty-cell">
                          No bowling stats recorded yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {match.innings1Summary?.aiSummary && (
                <div className="qa-item" style={{ marginTop: '1.25rem' }}>
                  <div className="qa-q">
                    Innings 1 Summary ({match.innings1Summary.battingTeam})
                  </div>
                  <div className="qa-a">
                    <p style={{ whiteSpace: 'pre-line' }}>
                      {match.innings1Summary.aiSummary}
                    </p>
                    <span className="comm-source">3-Highlight Summary</span>
                  </div>
                </div>
              )}

              {match.innings2Summary?.aiSummary && (
                <div className="qa-item" style={{ marginTop: '0.85rem' }}>
                  <div className="qa-q">
                    Innings 2 Summary ({match.innings2Summary.battingTeam})
                  </div>
                  <div className="qa-a">
                    <p style={{ whiteSpace: 'pre-line' }}>
                      {match.innings2Summary.aiSummary}
                    </p>
                    <span className="comm-source">3-Highlight Summary</span>
                  </div>
                </div>
              )}
            </section>
          )}

          {mainTab === 'ask' && (
            <section className="card panel-card" aria-label="Ask the Match AI">
              <div className="panel-head">
                <h3 className="panel-title">Ask the Match</h3>
                <span className="panel-meta">Grounded in PostgreSQL</span>
              </div>
              <p className="panel-desc">
                Ask about current score, run rate, top scorer, top bowler,
                target, or recent deliveries. Questions outside stored match
                data (weather, toss, future predictions) are refused.
              </p>

              <div className="prompt-chips">
                {[
                  'Who is the top scorer?',
                  'Who is the top bowler?',
                  'What is the current score and run rate?',
                  'What was the weather?',
                ].map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="prompt-chip"
                    onClick={() => handleAskSubmit(null, q)}
                    disabled={askLoading}
                  >
                    {q}
                  </button>
                ))}
              </div>

              <form className="inline-form" onSubmit={handleAskSubmit}>
                <input
                  type="text"
                  className="form-input"
                  placeholder={
                    isOffline
                      ? 'Reconnect to ask questions...'
                      : 'Ask a question about the match...'
                  }
                  maxLength={300}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  disabled={askLoading || isOffline}
                />
                <button
                  type="button"
                  className={`icon-mic-btn ${isListening ? 'is-listening' : ''}`}
                  onClick={handleToggleVoice}
                  disabled={askLoading || isOffline}
                  aria-label={isListening ? 'Stop listening' : 'Ask by voice'}
                  aria-pressed={isListening}
                  title={isListening ? 'Listening... Click to stop' : 'Ask by voice'}
                >
                  {isListening ? (
                    <>
                      <span className="listening-dot" aria-hidden="true" />
                      <span>Listening</span>
                    </>
                  ) : (
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" x2="12" y1="19" y2="22" />
                    </svg>
                  )}
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={askLoading || isOffline || !question.trim()}
                >
                  {askLoading ? 'Asking...' : 'Ask'}
                </button>
              </form>

              {voiceError && (
                <div className="alert alert-error" role="alert">
                  {voiceError}
                </div>
              )}

              {askError && (
                <div className="alert alert-error" role="alert">
                  {askError}
                </div>
              )}

              <div className="qa-history">
                {askHistory.map((item) => (
                  <div key={item.id} className="qa-item">
                    <div className="qa-q">{item.q}</div>
                    <div className="qa-a">
                      <p>{item.a}</p>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <span className="comm-source">
                          Source: {item.source}
                        </span>
                        <button
                          type="button"
                          className="prompt-chip icon-chip-btn"
                          onClick={() => handleSpeakToggle(item)}
                          aria-label={
                            speakingId === item.id
                              ? 'Stop speaking'
                              : 'Listen to answer'
                          }
                          title={
                            speakingId === item.id
                              ? 'Stop speaking'
                              : 'Listen'
                          }
                        >
                          {speakingId === item.id ? (
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <rect x="6" y="6" width="12" height="12" rx="2" />
                            </svg>
                          ) : (
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                              <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                              <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                            </svg>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
                {askHistory.length === 0 && (
                  <div className="empty-state">
                    <p>Try one of the quick questions above to get started.</p>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        {/* RIGHT SIDEBAR: Predictions, Leaderboard & Live Fan Chat */}
        <aside className="workspace-side" aria-label="Fan engagement">
          <div className="mobile-side-tabs">
            <button
              type="button"
              className={`segment-tab ${sideTab === 'predict' ? 'active' : ''}`}
              onClick={() => setSideTab('predict')}
            >
              Predict &amp; Board
            </button>
            <button
              type="button"
              className={`segment-tab ${sideTab === 'chat' ? 'active' : ''}`}
              onClick={() => setSideTab('chat')}
            >
              Fan Chat
            </button>
          </div>

          <div className={`side-group ${sideTab === 'predict' ? 'show' : ''}`}>
            {/* Predictions Card */}
            <section className="card panel-card" aria-label="Over predictions">
              <div className="panel-head">
                <h3 className="panel-title">Over Prediction</h3>
                <span className="points-hint">+10 exact · +3 near</span>
              </div>

              <form className="pred-form" onSubmit={handlePredictionSubmit}>
                <div className="pred-row">
                  <label className="form-label" htmlFor="pred-over">
                    Target Over (Inn {match.currentInningsNumber})
                  </label>
                  <input
                    id="pred-over"
                    type="number"
                    min={1}
                    max={match.oversPerInnings}
                    className="form-input over-input tabular"
                    value={predOver}
                    onChange={(e) => setPredOver(e.target.value)}
                  />
                </div>
                <p className="field-hint">
                  Next unlocked over: <strong>Over {nextAvailableOver}</strong>{' '}
                  (locks on first ball)
                </p>

                <div className="bucket-grid" role="group" aria-label="Runs bucket">
                  {['0-5', '6-10', '11+'].map((b) => (
                    <button
                      key={b}
                      type="button"
                      className={`bucket-btn ${predBucket === b ? 'active' : ''}`}
                      onClick={() => setPredBucket(b)}
                    >
                      <span className="bucket-range">{b}</span>
                      <span className="bucket-sub">runs</span>
                    </button>
                  ))}
                </div>

                {predStatus.text && (
                  <div
                    className={`alert ${
                      predStatus.type === 'error'
                        ? 'alert-error'
                        : 'alert-success'
                    }`}
                  >
                    {predStatus.text}
                  </div>
                )}

                <button
                  type="submit"
                  className="primary-button full-width"
                  disabled={predSubmitting || !hasUnlockedOver || isOffline}
                >
                  {isOffline
                    ? 'Offline — Reconnect to Predict'
                    : isAuthenticated
                      ? !hasUnlockedOver
                        ? 'All Overs Locked'
                        : predSubmitting
                          ? 'Locking in...'
                          : 'Lock In Prediction'
                      : 'Log In to Predict'}
                </button>
              </form>

              {myPredictions.length > 0 && (
                <div className="my-preds">
                  <h4 className="mini-heading">My Picks</h4>
                  <div className="pred-chips">
                    {myPredictions.slice(0, 4).map((p) => (
                      <div key={p.id} className="pred-chip">
                        <span>
                          Inn {p.innings} · Ov {p.over}: <strong>{p.bucket}</strong>
                        </span>
                        <span
                          className={`pred-result ${
                            p.isSettled
                              ? p.pointsAwarded === 10
                                ? 'won'
                                : p.pointsAwarded === 3
                                  ? 'near'
                                  : 'miss'
                              : 'pending'
                          }`}
                        >
                          {p.isSettled ? `+${p.pointsAwarded}` : 'Pending'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Leaderboard Card */}
            <section className="card panel-card" aria-label="Live leaderboard">
              <div className="panel-head">
                <h3 className="panel-title">Leaderboard</h3>
                <span className="panel-meta">Live</span>
              </div>

              <div className="lb-list">
                {leaderboard.map((row) => (
                  <div key={row.userId} className="lb-row">
                    <span className={`lb-rank rank-${row.rank}`}>
                      {row.rank}
                    </span>
                    <div className="lb-user">
                      <span className="lb-name">{row.name}</span>
                      <span className="lb-sub">
                        {row.exactMatches} exact · {row.predictionsCount} played
                      </span>
                    </div>
                    <span className="lb-pts tabular">{row.points} pts</span>
                  </div>
                ))}
                {leaderboard.length === 0 && (
                  <div className="empty-state compact">
                    <p>Leaderboard updates when overs finish.</p>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Live Fan Chat */}
          <div className={`side-group ${sideTab === 'chat' ? 'show' : ''}`}>
            <section className="card panel-card chat-card" aria-label="Fan chat">
              <div className="panel-head">
                <h3 className="panel-title">Fan Chat</h3>
                <span className="panel-meta">Moderated · 5/10s</span>
              </div>

              <div className="chat-stream" role="log" aria-live="polite">
                {chatMessages.map((m) => {
                  const isMine = user?.id && m.user?.id === user.id;
                  return (
                    <div
                      key={m.id}
                      className={`chat-bubble-row ${isMine ? 'mine' : ''}`}
                    >
                      {!isMine && (
                        <span className="avatar" aria-hidden="true">
                          {getInitials(m.user?.name)}
                        </span>
                      )}
                      <div className={`chat-bubble ${isMine ? 'mine' : ''}`}>
                        <div className="chat-bubble-head">
                          <strong>{isMine ? 'You' : m.user?.name || 'Fan'}</strong>
                          <span>
                            {new Date(m.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className="chat-bubble-text">{m.text}</p>
                      </div>
                    </div>
                  );
                })}
                {chatMessages.length === 0 && (
                  <div className="empty-state compact">
                    <p>No messages yet. Say hello to other fans!</p>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {chatStatus.text && (
                <div
                  className="alert alert-error"
                  role="alert"
                  style={{ marginTop: '0.6rem' }}
                >
                  {chatStatus.text}
                </div>
              )}

              <form className="chat-compose" onSubmit={handleChatSubmit}>
                <input
                  type="text"
                  className="form-input"
                  placeholder={
                    isOffline
                      ? 'Offline — chat disabled'
                      : isAuthenticated
                        ? 'Share a reaction...'
                        : 'Log in to chat'
                  }
                  maxLength={500}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  disabled={chatSending || isOffline}
                />
                <button
                  type="submit"
                  className="primary-button"
                  disabled={chatSending || isOffline}
                >
                  {isAuthenticated ? (chatSending ? '...' : 'Send') : 'Log In'}
                </button>
              </form>
            </section>
          </div>
        </aside>
      </div>
    </div>
  );
}
