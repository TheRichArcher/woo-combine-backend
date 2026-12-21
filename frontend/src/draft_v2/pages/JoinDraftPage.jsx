import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import DraftButton from '../components/DraftButton';
import DraftShell from '../components/DraftShell';
import { draftErrorMessage, joinDraftRoom } from '../api';
import { draftNewPath, draftRoomPath } from '../paths';
import { saveDraftSession } from '../session';

export default function JoinDraftPage() {
  const navigate = useNavigate();
  const params = useParams();
  const [searchParams] = useSearchParams();
  const initialCode = params.code || searchParams.get('code') || '';
  const [joinCode, setJoinCode] = useState(initialCode);
  const [coachName, setCoachName] = useState('');
  const [teamId, setTeamId] = useState('');
  const [teams, setTeams] = useState([]);
  const [pendingRoomId, setPendingRoomId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const shareHint = useMemo(() => {
    if (!joinCode) return '';
    return `Share link uses this code: ${joinCode}`;
  }, [joinCode]);

  const finishJoin = (result) => {
    const roomId = result.room_id || result.id;
    saveDraftSession(roomId, {
      token: result.token || result.coach_token,
      role: result.role || 'coach',
      team_id: result.team_id || teamId || null,
      join_code: result.join_code || joinCode,
    });
    navigate(draftRoomPath(roomId));
  };

  const submitJoin = async (selectedTeamId) => {
    setBusy(true);
    setError('');
    try {
      const result = await joinDraftRoom({
        join_code: joinCode.trim(),
        team_id: selectedTeamId || teamId || undefined,
        display_name: coachName.trim() || undefined,
      });

      if ((result.needs_team || (!result.team_id && (result.teams || []).length > 0)) && !selectedTeamId && !teamId) {
        setTeams(result.teams || []);
        setPendingRoomId(result.room_id || result.id || '');
        return;
      }

      finishJoin(result);
    } catch (err) {
      setError(draftErrorMessage(err, 'Could not join this draft room.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DraftShell title="Join a draft" subtitle="Enter the room join code from your commissioner.">
      <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <label className="block text-sm font-semibold text-slate-800">
          Join code
          <input
            value={joinCode}
            onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
            autoCapitalize="characters"
            data-testid="join-code-input"
          />
        </label>
        <label className="mt-4 block text-sm font-semibold text-slate-800">
          Coach name
          <input
            value={coachName}
            onChange={(event) => setCoachName(event.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </label>

        {teams.length > 0 ? (
          <fieldset className="mt-4">
            <legend className="text-sm font-semibold text-slate-800">Choose your team seat</legend>
            <div className="mt-2 space-y-2">
              {teams.map((team) => {
                const id = team.id || team.team_id;
                return (
                  <DraftButton
                    key={id}
                    variant={teamId === id ? 'primary' : 'neutral'}
                    className="w-full"
                    onClick={() => setTeamId(id)}
                  >
                    {team.name}
                  </DraftButton>
                );
              })}
            </div>
          </fieldset>
        ) : null}

        {shareHint ? <p className="mt-3 text-sm text-slate-600">{shareHint}</p> : null}
        {pendingRoomId ? <p className="mt-2 text-sm text-slate-600">Room found. Select a team seat to continue.</p> : null}
        {error ? <p className="mt-3 text-sm text-red-700">{error}</p> : null}

        <DraftButton
          className="mt-4 w-full"
          disabled={busy || !joinCode.trim() || (teams.length > 0 && !teamId)}
          onClick={() => submitJoin(teamId)}
        >
          {busy ? 'Joining' : 'Join draft room'}
        </DraftButton>
        <Link
          to={draftNewPath()}
          className="mt-3 inline-flex w-full items-center justify-center rounded-lg bg-brand-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
        >
          Create a room
        </Link>
      </div>
    </DraftShell>
  );
}
