import { useEffect, useRef, useState } from 'react';

function getWsBaseUrl() {
  if (import.meta.env.VITE_WS_BASE_URL) {
    return import.meta.env.VITE_WS_BASE_URL.replace(/\/$/, '');
  }
  const apiBase =
    import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';
  return apiBase.replace(/^http/i, 'ws').replace(/\/$/, '');
}

export function useMatchSocket({
  matchId = 'demo',
  initialSeq = 0,
  onBall,
  onCommentary,
  onLeaderboard,
  onChat,
}) {
  const [connectionState, setConnectionState] = useState('connecting');
  const [lastSeq, setLastSeq] = useState(initialSeq);
  const lastSeqRef = useRef(initialSeq);
  const retryAttemptRef = useRef(0);

  const handlersRef = useRef({ onBall, onCommentary, onLeaderboard, onChat });
  handlersRef.current = { onBall, onCommentary, onLeaderboard, onChat };

  useEffect(() => {
    if (initialSeq > lastSeqRef.current) {
      lastSeqRef.current = initialSeq;
      setLastSeq(initialSeq);
    }
  }, [initialSeq]);

  useEffect(() => {
    let ws = null;
    let reconnectTimer = null;
    let isUnmounted = false;

    function connect() {
      if (isUnmounted) return;
      setConnectionState(
        retryAttemptRef.current > 0 ? 'reconnecting' : 'connecting'
      );

      const wsUrl = `${getWsBaseUrl()}/ws?matchId=${encodeURIComponent(
        matchId
      )}&since=${lastSeqRef.current}`;

      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (isUnmounted) return;
        retryAttemptRef.current = 0;
        setConnectionState('connected');
      };

      ws.onmessage = (event) => {
        if (isUnmounted) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === 'ball' && typeof msg.seq === 'number') {
            if (msg.seq <= lastSeqRef.current) return;
            lastSeqRef.current = msg.seq;
            setLastSeq(msg.seq);
            handlersRef.current.onBall?.(msg);
          } else if (msg?.type === 'commentary') {
            handlersRef.current.onCommentary?.(msg);
          } else if (msg?.type === 'leaderboard') {
            handlersRef.current.onLeaderboard?.(msg);
          } else if (msg?.type === 'chat') {
            handlersRef.current.onChat?.(msg);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      };

      ws.onclose = () => {
        if (isUnmounted) return;
        setConnectionState('reconnecting');
        const delayMs = Math.min(
          15000,
          1000 * Math.pow(2, retryAttemptRef.current)
        );
        retryAttemptRef.current += 1;
        reconnectTimer = setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        ws?.close();
      };
    }

    connect();

    return () => {
      isUnmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      setConnectionState('disconnected');
    };
  }, [matchId]);

  return { connectionState, lastSeq };
}
