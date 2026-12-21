import { useCallback, useEffect, useRef, useState } from 'react';
import { buildDraftSocketUrl, getDraftRoom } from './api';
import { normalizeRoom } from './roomState';

const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8000;

export default function useDraftRoomSocket(roomId, token) {
  const [room, setRoom] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [error, setError] = useState(null);
  const socketRef = useRef(null);
  const backoffRef = useRef(INITIAL_BACKOFF_MS);
  const reconnectTimerRef = useRef(null);
  const closedByUserRef = useRef(false);
  const roomIdRef = useRef(roomId);
  const tokenRef = useRef(token);

  roomIdRef.current = roomId;
  tokenRef.current = token;

  const applyState = useCallback((payload) => {
    const next = normalizeRoom(payload);
    if (next) {
      setRoom(next);
      setError(null);
    }
  }, []);

  const resync = useCallback(async () => {
    if (!roomIdRef.current) return;
    const data = await getDraftRoom(roomIdRef.current, tokenRef.current);
    applyState(data);
    return data;
  }, [applyState]);

  useEffect(() => {
    if (!roomId) return undefined;

    closedByUserRef.current = false;
    let cancelled = false;

    const clearReconnect = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const connect = () => {
      if (cancelled || closedByUserRef.current) return;
      setConnectionStatus((current) => (current === 'live' ? 'reconnecting' : current === 'connecting' ? 'connecting' : 'reconnecting'));

      const socket = new WebSocket(buildDraftSocketUrl(roomId, token));
      socketRef.current = socket;

      socket.onopen = () => {
        if (cancelled) return;
        backoffRef.current = INITIAL_BACKOFF_MS;
        setConnectionStatus('live');
        try {
          socket.send(JSON.stringify({ type: 'resync' }));
        } catch {
          // Ignore send errors; HTTP resync still runs.
        }
        resync().catch((err) => {
          setError(err?.response?.data?.detail || err.message || 'Could not load draft room');
        });
      };

      socket.onmessage = (event) => {
        if (cancelled) return;
        try {
          const message = JSON.parse(event.data);
          if (message?.type === 'state' || message?.state || message?.room || message?.teams) {
            applyState(message.state || message.payload || message);
          }
        } catch {
          // Ignore malformed frames and wait for the next state message.
        }
      };

      socket.onerror = () => {
        if (!cancelled) setConnectionStatus('reconnecting');
      };

      socket.onclose = () => {
        if (cancelled || closedByUserRef.current) return;
        setConnectionStatus('reconnecting');
        const delay = backoffRef.current;
        backoffRef.current = Math.min(backoffRef.current * 2, MAX_BACKOFF_MS);
        clearReconnect();
        reconnectTimerRef.current = setTimeout(connect, delay);
      };
    };

    setConnectionStatus('connecting');
    resync().catch((err) => {
      setError(err?.response?.data?.detail || err.message || 'Could not load draft room');
    });
    connect();

    return () => {
      cancelled = true;
      closedByUserRef.current = true;
      clearReconnect();
      if (socketRef.current) {
        socketRef.current.close();
        socketRef.current = null;
      }
    };
  }, [roomId, token, applyState, resync]);

  return {
    room,
    setRoom,
    connectionStatus,
    error,
    resync,
    applyState,
  };
}
