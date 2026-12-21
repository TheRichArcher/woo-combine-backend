import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../lib/api';
import {
  buildCombineSnapshot,
  createDraftRoom,
  draftErrorMessage,
  getDraftStatus,
  importDraftCombine,
  isDraftDisabledError,
} from '../api';
import { saveDraftSession } from '../session';
import DraftButton from './DraftButton';

async function loadSnapshot(eventId, providedPlayers) {
  if (providedPlayers && providedPlayers.length > 0) {
    return buildCombineSnapshot(providedPlayers);
  }
  if (!eventId) return [];

  try {
    const rankings = await api.get(`/rankings?event_id=${encodeURIComponent(eventId)}`);
    const ranked = rankings.data?.rankings || rankings.data || [];
    if (Array.isArray(ranked) && ranked.length > 0) {
      return buildCombineSnapshot(ranked);
    }
  } catch {
    // Fall through to the player list.
  }

  const players = await api.get(`/players?event_id=${encodeURIComponent(eventId)}&page=1&limit=500`);
  const list = Array.isArray(players.data) ? players.data : players.data?.players || [];
  return buildCombineSnapshot(list);
}

export default function SendToWooDraftButton({
  eventId,
  leagueId,
  eventName,
  players,
  className = '',
}) {
  const navigate = useNavigate();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getDraftStatus()
      .then(() => {
        if (!cancelled) setVisible(true);
      })
      .catch((err) => {
        if (!cancelled) setVisible(!isDraftDisabledError(err) && err?.response?.status !== 404);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleClick = async () => {
    setBusy(true);
    setError('');
    try {
      const snapshot = await loadSnapshot(eventId, players);
      if (snapshot.length === 0) {
        setError('No ranked players are available to send.');
        return;
      }

      const room = await createDraftRoom({
        name: eventName ? `${eventName} Draft` : 'Combine Draft',
        source: 'combine',
        event_id: eventId || null,
        league_id: leagueId || null,
        draft_type: 'snake',
        pick_timer_seconds: 0,
        teams: ['Team 1', 'Team 2', 'Team 3', 'Team 4'],
      });

      const roomId = room.id || room.room_id;
      const token = room.commissioner_token || room.token;
      await importDraftCombine(
        roomId,
        {
          event_id: eventId || null,
          league_id: leagueId || null,
          players: snapshot,
        },
        token,
      );

      saveDraftSession(roomId, {
        token,
        role: 'commissioner',
        join_code: room.join_code,
      });
      navigate(`/draft-v2/rooms/${roomId}`);
    } catch (err) {
      if (isDraftDisabledError(err)) {
        setVisible(false);
        return;
      }
      setError(draftErrorMessage(err, 'Could not send this combine to Woo Draft.'));
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <div className={className}>
      <DraftButton onClick={handleClick} disabled={busy} className="w-full sm:w-auto">
        {busy ? 'Sending to Woo Draft' : 'Send to Woo Draft'}
      </DraftButton>
      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
