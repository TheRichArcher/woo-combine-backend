import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import ConfirmPanel from '../components/ConfirmPanel';
import DraftButton from '../components/DraftButton';
import DraftShell from '../components/DraftShell';
import PlayerBadges from '../components/PlayerBadges';
import {
  completeDraftRoom,
  downloadDraftExport,
  draftErrorMessage,
  overrideDraftPick,
  pauseDraftRoom,
  pickDraftPlayer,
  resumeDraftRoom,
  saveDraftQueue,
  startDraftRoom,
  undoDraftPick,
} from '../api';
import { downloadTextFile, exportRoomRosterCsv } from '../csv';
import {
  availablePlayers,
  canCoachPick,
  coachTeamId,
  currentTeam,
  isCommissioner,
} from '../roomState';
import { readDraftSession } from '../session';
import useDraftRoomSocket from '../useDraftRoomSocket';

function remainingSeconds(timerEndsAt) {
  if (!timerEndsAt) return null;
  const end = typeof timerEndsAt === 'number' ? timerEndsAt : Date.parse(timerEndsAt);
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.ceil((end - Date.now()) / 1000));
}

export default function DraftRoomPage() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const session = readDraftSession(roomId);
  const token = session?.token;
  const { room, setRoom, connectionStatus, error, resync, applyState } = useDraftRoomSocket(roomId, token);
  const [view, setView] = useState('grid');
  const [query, setQuery] = useState('');
  const [divisionFilter, setDivisionFilter] = useState('all');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [confirmComplete, setConfirmComplete] = useState(false);
  const [overridePlayerId, setOverridePlayerId] = useState('');
  const [clock, setClock] = useState(null);

  useEffect(() => {
    if (!session) {
      navigate(`/draft-v2/join`);
    }
  }, [session, navigate]);

  useEffect(() => {
    const tick = () => setClock(remainingSeconds(room?.timer_ends_at));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [room?.timer_ends_at]);

  const pool = useMemo(() => availablePlayers(room), [room]);
  const divisions = useMemo(() => {
    const values = new Set(pool.map((player) => player.division).filter(Boolean));
    return Array.from(values);
  }, [pool]);

  const filteredPool = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return pool.filter((player) => {
      const matchesQuery = !needle || player.name.toLowerCase().includes(needle);
      const matchesDivision = divisionFilter === 'all' || player.division === divisionFilter;
      return matchesQuery && matchesDivision;
    });
  }, [pool, query, divisionFilter]);

  const commissioner = isCommissioner(session, room);
  const myTeamId = coachTeamId(session, room);
  const onClock = currentTeam(room);
  const myTurn = canCoachPick(session, room);
  const queueIds = (room?.queues && myTeamId && room.queues[myTeamId]) || [];
  const queuePlayers = queueIds
    .map((id) => (room?.players || []).find((player) => player.id === id))
    .filter(Boolean);

  const runAction = async (fn) => {
    setBusy(true);
    setActionError('');
    try {
      const result = await fn();
      if (result) applyState(result);
      else await resync();
    } catch (err) {
      setActionError(draftErrorMessage(err, 'That draft action did not go through.'));
    } finally {
      setBusy(false);
    }
  };

  const handlePick = (playerId) => runAction(() => pickDraftPlayer(roomId, { player_id: playerId }, token));

  const updateQueue = async (nextIds) => {
    if (!myTeamId) return;
    await runAction(() => saveDraftQueue(roomId, { team_id: myTeamId, player_ids: nextIds }, token));
    setRoom((current) => {
      if (!current) return current;
      return {
        ...current,
        queues: { ...current.queues, [myTeamId]: nextIds },
      };
    });
  };

  const moveQueue = (index, direction) => {
    const next = [...queueIds];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    const swap = next[index];
    next[index] = next[target];
    next[target] = swap;
    updateQueue(next);
  };

  const handleExport = async () => {
    setBusy(true);
    setActionError('');
    try {
      const blob = await downloadDraftExport(roomId, token);
      const text = typeof blob === 'string' ? blob : await blob.text();
      downloadTextFile(`${room?.name || 'woo-draft'}-rosters.csv`, text);
    } catch {
      const csv = exportRoomRosterCsv(room);
      downloadTextFile(`${room?.name || 'woo-draft'}-rosters.csv`, csv);
    } finally {
      setBusy(false);
    }
  };

  if (!room) {
    return (
      <DraftShell title="Draft room" connectionStatus={connectionStatus}>
        <p className="text-sm text-slate-700">{error || 'Loading draft room.'}</p>
      </DraftShell>
    );
  }

  if (room.status === 'COMPLETED') {
    return (
      <DraftShell title={room.name} subtitle="Draft complete" joinCode={room.join_code} connectionStatus={connectionStatus}>
        <div className="mb-4">
          <DraftButton onClick={handleExport} disabled={busy} data-testid="export-roster-csv">
            Export Roster CSV
          </DraftButton>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {room.teams.map((team) => (
            <section key={team.id} className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-lg font-bold text-slate-900">{team.name}</h2>
              <ol className="mt-3 space-y-2">
                {(team.players || []).map((player, index) => (
                  <li key={player.id || `${team.id}-${index}`} className="rounded-lg bg-slate-50 px-3 py-2 text-sm">
                    {index + 1}. {player.name || player.player_name}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </DraftShell>
    );
  }

  return (
    <DraftShell
      title={room.name}
      subtitle={commissioner ? 'Commissioner controls are on.' : 'Coach seat'}
      joinCode={room.join_code}
      connectionStatus={connectionStatus}
    >
      <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">On the clock</p>
          <p className="mt-1 text-lg font-bold text-slate-900">{onClock?.name || 'Waiting to start'}</p>
          <p className="text-sm text-slate-600">Pick {room.current_pick_number}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pick timer</p>
          <p className="mt-1 text-lg font-bold text-slate-900" data-testid="pick-timer">
            {clock === null ? 'Off' : `${clock}s`}
          </p>
          <p className="text-sm text-slate-600">{room.paused || room.status === 'PAUSED' ? 'Paused' : room.status}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Your seat</p>
          <p className="mt-1 text-lg font-bold text-slate-900">
            {commissioner ? 'Commissioner' : room.teams.find((team) => team.id === myTeamId)?.name || 'Coach'}
          </p>
          <p className="text-sm text-slate-600">{myTurn ? 'You can pick now.' : 'Waiting for the current team.'}</p>
        </div>
      </div>

      {room.status === 'SETUP' && commissioner ? (
        <div className="mb-4">
          <DraftButton onClick={() => runAction(() => startDraftRoom(roomId, token))} disabled={busy}>
            Start draft
          </DraftButton>
        </div>
      ) : null}

      {commissioner ? (
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <DraftButton variant="neutral" onClick={() => runAction(() => pauseDraftRoom(roomId, token))} disabled={busy}>
            Pause
          </DraftButton>
          <DraftButton variant="neutral" onClick={() => runAction(() => resumeDraftRoom(roomId, token))} disabled={busy}>
            Resume
          </DraftButton>
          <DraftButton variant="danger" onClick={() => setConfirmUndo(true)} disabled={busy}>
            Undo
          </DraftButton>
          <DraftButton variant="success" onClick={() => setConfirmComplete(true)} disabled={busy}>
            Complete Draft
          </DraftButton>
        </div>
      ) : null}

      {confirmUndo ? (
        <div className="mb-4">
          <ConfirmPanel
            title="Undo last pick"
            body="This undo also reverses linked sibling picks."
            confirmLabel="Undo last pick"
            busy={busy}
            onCancel={() => setConfirmUndo(false)}
            onConfirm={() => {
              setConfirmUndo(false);
              runAction(() => undoDraftPick(roomId, token));
            }}
          />
        </div>
      ) : null}

      {confirmComplete ? (
        <div className="mb-4">
          <ConfirmPanel
            title="Complete draft"
            body="This closes picking and shows the final team rosters."
            confirmLabel="Complete Draft"
            busy={busy}
            onCancel={() => setConfirmComplete(false)}
            onConfirm={() => {
              setConfirmComplete(false);
              runAction(() => completeDraftRoom(roomId, token));
            }}
          />
        </div>
      ) : null}

      {commissioner ? (
        <div className="mb-4 rounded-xl border border-slate-200 bg-white p-4">
          <label className="block text-sm font-semibold text-slate-800">
            Override pick
            <select
              value={overridePlayerId}
              onChange={(event) => setOverridePlayerId(event.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select a player</option>
              {pool.map((player) => (
                <option key={player.id} value={player.id}>
                  {player.name}
                </option>
              ))}
            </select>
          </label>
          <DraftButton
            className="mt-3"
            disabled={busy || !overridePlayerId}
            onClick={() => runAction(() => overrideDraftPick(roomId, { player_id: overridePlayerId }, token))}
          >
            Pick for current team
          </DraftButton>
        </div>
      ) : null}

      {actionError ? <p className="mb-4 text-sm text-red-700">{actionError}</p> : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 xl:col-span-2">
          <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-lg font-bold text-slate-900">Available players</h2>
            <div className="flex gap-2">
              <DraftButton variant={view === 'grid' ? 'primary' : 'neutral'} onClick={() => setView('grid')}>
                Grid
              </DraftButton>
              <DraftButton variant={view === 'list' ? 'primary' : 'neutral'} onClick={() => setView('list')}>
                List
              </DraftButton>
            </div>
          </div>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search players"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={divisionFilter}
              onChange={(event) => setDivisionFilter(event.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="all">All divisions</option>
              {divisions.map((division) => (
                <option key={division} value={division}>
                  {division}
                </option>
              ))}
            </select>
          </div>
          <div className={view === 'grid' ? 'grid grid-cols-1 gap-3 sm:grid-cols-2' : 'space-y-2'}>
            {filteredPool.map((player) => (
              <article key={player.id} className="min-w-0 rounded-lg border border-slate-200 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-slate-900">{player.name}</h3>
                    <p className="text-sm text-slate-600">
                      {player.division}
                      {player.rank !== null && player.rank !== undefined ? ` | Rank ${player.rank}` : ''}
                      {player.score !== null && player.score !== undefined ? ` | Score ${player.score}` : ''}
                    </p>
                  </div>
                  {myTurn ? (
                    <DraftButton onClick={() => handlePick(player.id)} disabled={busy}>
                      Pick
                    </DraftButton>
                  ) : null}
                </div>
                <PlayerBadges player={player} />
                {myTeamId ? (
                  <DraftButton
                    variant="neutral"
                    className="mt-2"
                    onClick={() => updateQueue([...queueIds, player.id])}
                    disabled={busy || queueIds.includes(player.id)}
                  >
                    Add to queue
                  </DraftButton>
                ) : null}
              </article>
            ))}
          </div>
        </section>

        <aside className="min-w-0 space-y-4">
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-lg font-bold text-slate-900">Draft board</h2>
            <div className="mt-3 space-y-3">
              {room.teams.map((team) => (
                <div key={team.id} className="rounded-lg bg-slate-50 p-3">
                  <p className="font-semibold text-slate-900">{team.name}</p>
                  <ul className="mt-2 space-y-1 text-sm text-slate-700">
                    {(team.players || []).length === 0 ? <li>No picks yet</li> : null}
                    {(team.players || []).map((player, index) => (
                      <li key={player.id || `${team.id}-${index}`}>{player.name || player.player_name}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {myTeamId ? (
            <section className="rounded-xl border border-slate-200 bg-white p-4">
              <h2 className="text-lg font-bold text-slate-900">Pick queue</h2>
              <ul className="mt-3 space-y-2">
                {queuePlayers.length === 0 ? <li className="text-sm text-slate-600">Queue is empty.</li> : null}
                {queuePlayers.map((player, index) => (
                  <li key={player.id} className="rounded-lg bg-slate-50 p-2">
                    <p className="text-sm font-semibold text-slate-900">{player.name}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <DraftButton variant="neutral" onClick={() => moveQueue(index, -1)}>
                        Move up
                      </DraftButton>
                      <DraftButton variant="neutral" onClick={() => moveQueue(index, 1)}>
                        Move down
                      </DraftButton>
                      <DraftButton
                        variant="danger"
                        onClick={() => updateQueue(queueIds.filter((id) => id !== player.id))}
                      >
                        Remove
                      </DraftButton>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </aside>
      </div>
    </DraftShell>
  );
}
