import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { useMatchSocket } from '../hooks/useMatchSocket';

function formatBallBadge(ball) {
  if (ball.isWicket) return { label: 'W', cls: 'pill-wicket' };
  if (ball.extraType === 'WIDE') return { label: `${ball.extras}Wd`, cls: 'pill-extra' };
  if (ball.extraType === 'NO_BALL') return { label: `${ball.runs + ball.extras}Nb`, cls: 'pill-extra' };
  if (ball.runs === 6) return { label: '6', cls: 'pill-six' };
  if (ball.runs === 4) return { label: '4', cls: 'pill-four' };
  return { label: String(ball.runs), cls: 'pill-run' };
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
  const [activeTab, setActiveTab] = useState('feed');

  // Prediction form state
  const [predBucket, setPredBucket] = useState('6-10');
  const [predOver, setPredOver] = useState(2);
  const [predStatus, setPredStatus] = useState({ type: '', text: '' });
  const [predSubmitting, setPredSubmitting] = useState(false);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatStatus, setChatStatus] = useState({ type: '', text: '' });
  const [chatSending, setChatSending] = useState(false);

  // Ask the Match state
  const [question, setQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState(null);
  const [askError, setAskError] = useState('');
  const [askLoading, setAskLoading] = useState(false);

  // Admin simulate state
  const [simLoading, setSimLoading] = useState(false);

  const loadMatchData = useCallback(async () => {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        fetchMatch(matchId),
        fetchLeaderboard(matchId),
        fetchChatHistory(matchId),
      ]);
      setMatch(matchRes.match);
      setBalls(matchRes.match?.recentBalls || []);
      setLeaderboard(lbRes.leaderboard || []);
      setChatMessages(chatRes.messages || []);
      setLoadError('');

      const curOver = matchRes.match?.currentInnings
        ? Math.floor(matchRes.match.currentInnings.legalBalls / 6) + 2
        : 2;
      setPredOver(Math.min(matchRes.match?.oversPerInnings || 20, curOver));
    } catch (err) {
      setLoadError(err.message || 'Failed to load match data.');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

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

  const handleWsBall = useCallback(
    (ballMsg) => {
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ballMsg.seq)) return prev;
        return [ballMsg, ...prev].slice(0, 40);
      });

      if (ballMsg.scoreboard) {
        setMatch((prev) =>
          prev
            ? {
                ...prev,
                lastBallSeq: Math.max(prev.lastBallSeq || 0, ballMsg.seq),
                currentInnings: {
                  ...prev.currentInnings,
                  ...ballMsg.scoreboard,
                },
              }
            : prev
        );
      }

      // Refresh full scorecard when wickets fall, overs finish, or innings change
      if (
        ballMsg.isWicket ||
        (ballMsg.scoreboard && ballMsg.scoreboard.legalBalls % 6 === 0)
      ) {
        fetchMatch(matchId)
          .then((res) => setMatch(res.match))
          .catch(() => {});
        if (isAuthenticated && token) {
          fetchMyPredictions(matchId, token)
            .then((res) => setMyPredictions(res.predictions || []))
            .catch(() => {});
        }
      }
    },
    [matchId, isAuthenticated, token]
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
        text: `Prediction saved for Innings ${res.prediction.innings}, Over ${res.prediction.over}: ${res.prediction.bucket} runs.`,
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

  const handleAskSubmit = async (e) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed) return;
    setAskError('');
    setAskLoading(true);
    try {
      const res = await askMatch(matchId, trimmed);
      setAskAnswer(res);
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
      setMatch(res.match);
    } catch (err) {
      setLoadError(err.message);
    } finally {
      setSimLoading(false);
    }
  };

  if (loading) {
    return (
      <section className="card" aria-busy="true">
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
          Retry
        </button>
      </section>
    );
  }

  const ci = match?.currentInnings;

  return (
    <div className="match-centre">
      <section className="card scoreboard-card" aria-label="Live scoreboard">
        <div className="scoreboard-top">
          <div className="live-indicator">
            <span className="live-dot" aria-hidden="true" />
            <span>LIVE · Cycle {match.currentCycleNumber}</span>
          </div>

          <div className="ws-status-group">
            <span className={`ws-pill ws-${connectionState}`}>
              WS: {connectionState} · seq #{lastSeq}
            </span>
            {user?.role === 'ADMIN' && (
              <button
                type="button"
                className="secondary-button"
                onClick={handleAdminSimulate}
                disabled={simLoading}
              >
                {simLoading ? 'Simulating...' : '+ Simulate Ball'}
              </button>
            )}
          </div>
        </div>

        <h2 className="match-title">{match.title}</h2>

        {ci && (
          <div className="score-main">
            <div>
              <div className="score-team">
                {ci.battingTeam} · Innings {ci.inningsNumber}
              </div>
              <div className="score-big">
                {ci.runs}/{ci.wickets}
                <span className="score-overs"> ({ci.overs} ov)</span>
              </div>
            </div>

            <div className="score-metrics">
              <div>
                <span className="metric-label">RR</span>
                <span className="metric-value">{ci.runRate}</span>
              </div>
              {match.target != null && (
                <div>
                  <span className="metric-label">Target</span>
                  <span className="metric-value">{match.target}</span>
                </div>
              )}
              {match.requiredRunRate != null && (
                <div>
                  <span className="metric-label">RRR</span>
                  <span className="metric-value">{match.requiredRunRate}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {match.lastCompletedCycleResult && (
          <p className="last-result">
            Previous cycle result: <strong>{match.lastCompletedCycleResult}</strong>
          </p>
        )}

        <div className="recent-strip" aria-label="Recent deliveries">
          {balls.slice(0, 12).map((b) => {
            const badge = formatBallBadge(b);
            return (
              <span
                key={b.seq}
                className={`ball-pill ${badge.cls}`}
                title={`Seq #${b.seq} (${b.over}.${b.ballInOver})`}
              >
                {badge.label}
              </span>
            );
          })}
          {balls.length === 0 && (
            <span className="card-subtitle">Waiting for first delivery...</span>
          )}
        </div>
      </section>

      <nav className="centre-tabs" aria-label="Match centre sections">
        {[
          { id: 'feed', label: 'Ball-by-Ball' },
          { id: 'scorecard', label: 'Scorecard' },
          { id: 'predict', label: 'Predict & Board' },
          { id: 'chat', label: 'Fan Chat' },
          { id: 'ask', label: 'Ask AI' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            className={`centre-tab ${activeTab === t.id ? 'active' : ''}`}
            onClick={() => setActiveTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {activeTab === 'feed' && (
        <section className="card" aria-label="Ball-by-ball commentary feed">
          <h3 className="section-title">Ball-by-Ball &amp; AI Commentary</h3>
          <div className="feed-list">
            {balls.map((b) => {
              const badge = formatBallBadge(b);
              return (
                <article key={b.seq} className="feed-item">
                  <span className={`ball-pill ${badge.cls}`}>{badge.label}</span>
                  <div className="feed-body">
                    <div className="feed-meta">
                      <strong>
                        Over {b.over - 1}.{b.ballInOver}
                      </strong>
                      <span>
                        {b.bowler?.name} to {b.batsman?.name}
                      </span>
                      <span className="seq-tag">seq #{b.seq}</span>
                    </div>
                    <p className="feed-commentary">
                      {b.commentary || 'Generating commentary...'}
                    </p>
                    {b.commentarySource && (
                      <span className="source-tag">
                        {b.commentarySource === 'ai'
                          ? 'AI Commentary'
                          : 'Factual Fallback'}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
            {balls.length === 0 && (
              <p className="card-subtitle">No deliveries recorded yet.</p>
            )}
          </div>
        </section>
      )}

      {activeTab === 'scorecard' && (
        <section className="card" aria-label="Current innings scorecard">
          <h3 className="section-title">Batting</h3>
          <div className="table-wrap">
            <table className="stats-table">
              <thead>
                <tr>
                  <th>Batter</th>
                  <th>R</th>
                  <th>B</th>
                  <th>4s</th>
                  <th>6s</th>
                  <th>SR</th>
                </tr>
              </thead>
              <tbody>
                {match.batting.map((b) => (
                  <tr key={b.playerId}>
                    <td>
                      {b.name} {b.isOut ? `(${b.wicketType || 'out'})` : '*'}
                    </td>
                    <td>{b.runs}</td>
                    <td>{b.ballsFaced}</td>
                    <td>{b.fours}</td>
                    <td>{b.sixes}</td>
                    <td>{b.strikeRate}</td>
                  </tr>
                ))}
                {match.batting.length === 0 && (
                  <tr>
                    <td colSpan="6" className="card-subtitle">
                      No batting stats yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <h3 className="section-title" style={{ marginTop: '1.25rem' }}>
            Bowling
          </h3>
          <div className="table-wrap">
            <table className="stats-table">
              <thead>
                <tr>
                  <th>Bowler</th>
                  <th>O</th>
                  <th>R</th>
                  <th>W</th>
                  <th>Econ</th>
                </tr>
              </thead>
              <tbody>
                {match.bowling.map((bw) => (
                  <tr key={bw.playerId}>
                    <td>{bw.name}</td>
                    <td>{bw.overs}</td>
                    <td>{bw.runsConceded}</td>
                    <td>{bw.wickets}</td>
                    <td>{bw.economy}</td>
                  </tr>
                ))}
                {match.bowling.length === 0 && (
                  <tr>
                    <td colSpan="5" className="card-subtitle">
                      No bowling stats yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'predict' && (
        <div className="two-col">
          <section className="card" aria-label="Over predictions">
            <h3 className="section-title">Predict Next Over Runs</h3>
            <p className="card-subtitle">
              10 pts for exact bucket · 3 pts for adjacent bucket. Locks on the
              first ball of the over.
            </p>
            <form
              className="stack-sm"
              onSubmit={handlePredictionSubmit}
              style={{ marginTop: '0.9rem' }}
            >
              <label className="form-label" htmlFor="pred-over">
                Over (Innings {match.currentInningsNumber}, suggested{' '}
                {nextAvailableOver})
              </label>
              <input
                id="pred-over"
                type="number"
                min={1}
                max={match.oversPerInnings}
                className="form-input"
                value={predOver}
                onChange={(e) => setPredOver(e.target.value)}
              />

              <div className="bucket-row" role="group" aria-label="Runs bucket">
                {['0-5', '6-10', '11+'].map((b) => (
                  <button
                    key={b}
                    type="button"
                    className={`bucket-btn ${predBucket === b ? 'active' : ''}`}
                    onClick={() => setPredBucket(b)}
                  >
                    {b} runs
                  </button>
                ))}
              </div>

              {predStatus.text && (
                <div
                  className={`alert ${
                    predStatus.type === 'error' ? 'alert-error' : 'alert-success'
                  }`}
                >
                  {predStatus.text}
                </div>
              )}

              <button
                type="submit"
                className="primary-button"
                disabled={predSubmitting}
              >
                {isAuthenticated
                  ? predSubmitting
                    ? 'Submitting...'
                    : 'Lock In Prediction'
                  : 'Log In to Predict'}
              </button>
            </form>

            {myPredictions.length > 0 && (
              <div style={{ marginTop: '1rem' }}>
                <h4 className="mini-title">My Predictions</h4>
                <ul className="simple-list">
                  {myPredictions.slice(0, 6).map((p) => (
                    <li key={p.id}>
                      Innings {p.innings}, Over {p.over}: <strong>{p.bucket}</strong>{' '}
                      {p.isSettled
                        ? `→ Actual ${p.actualBucket} (+${p.pointsAwarded} pts)`
                        : '(Pending)'}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className="card" aria-label="Live leaderboard">
            <h3 className="section-title">Live Leaderboard</h3>
            <div className="table-wrap">
              <table className="stats-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Fan</th>
                    <th>Pts</th>
                    <th>Exact</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((row) => (
                    <tr key={row.userId}>
                      <td>{row.rank}</td>
                      <td>{row.name}</td>
                      <td>
                        <strong>{row.points}</strong>
                      </td>
                      <td>{row.exactMatches}</td>
                    </tr>
                  ))}
                  {leaderboard.length === 0 && (
                    <tr>
                      <td colSpan="4" className="card-subtitle">
                        No settled predictions yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {activeTab === 'chat' && (
        <section className="card" aria-label="Real-time fan chat">
          <h3 className="section-title">Fan Chat (Moderated · 5 msgs / 10s)</h3>
          <div className="chat-box" role="log" aria-live="polite">
            {chatMessages.map((m) => (
              <div key={m.id} className="chat-msg">
                <div className="chat-meta">
                  <strong>{m.user?.name || 'Fan'}</strong>
                  <span>{new Date(m.createdAt).toLocaleTimeString()}</span>
                </div>
                <p className="chat-text">{m.text}</p>
              </div>
            ))}
            {chatMessages.length === 0 && (
              <p className="card-subtitle">
                No messages yet. Start the match conversation!
              </p>
            )}
          </div>

          {chatStatus.text && (
            <div className="alert alert-error" role="alert" style={{ marginTop: '0.75rem' }}>
              {chatStatus.text}
            </div>
          )}

          <form className="chat-form" onSubmit={handleChatSubmit}>
            <input
              type="text"
              className="form-input"
              placeholder={
                isAuthenticated
                  ? 'Type a message...'
                  : 'Log in to join the fan chat'
              }
              maxLength={500}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              disabled={chatSending}
            />
            <button
              type="submit"
              className="primary-button"
              disabled={chatSending}
            >
              {isAuthenticated ? (chatSending ? 'Sending...' : 'Send') : 'Log In'}
            </button>
          </form>
        </section>
      )}

      {activeTab === 'ask' && (
        <section className="card" aria-label="Ask the Match AI assistant">
          <h3 className="section-title">Ask the Match</h3>
          <p className="card-subtitle">
            Grounded strictly in PostgreSQL match data. Unsupported questions
            (like weather or toss) are refused.
          </p>

          <div className="quick-questions">
            {[
              'Who is the top scorer?',
              'Who is the top bowler?',
              'What is the current score and run rate?',
              'What was the weather?',
            ].map((q) => (
              <button
                key={q}
                type="button"
                className="secondary-button"
                onClick={() => setQuestion(q)}
              >
                {q}
              </button>
            ))}
          </div>

          <form className="chat-form" onSubmit={handleAskSubmit}>
            <input
              type="text"
              className="form-input"
              placeholder="Ask about score, top scorer, wickets, target..."
              maxLength={300}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={askLoading}
            />
            <button
              type="submit"
              className="primary-button"
              disabled={askLoading}
            >
              {askLoading ? 'Thinking...' : 'Ask'}
            </button>
          </form>

          {askError && (
            <div className="alert alert-error" role="alert" style={{ marginTop: '0.75rem' }}>
              {askError}
            </div>
          )}

          {askAnswer && (
            <div className="answer-box" role="status">
              <p>{askAnswer.answer}</p>
              <span className="source-tag">Source: {askAnswer.source}</span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
