import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import DraftButton from '../components/DraftButton';
import DraftShell from '../components/DraftShell';
import RosterBuilder from '../components/RosterBuilder';
import { createDraftRoom, draftErrorMessage, importDraftCombine, importDraftCsv } from '../api';
import { readCombineSnapshot, saveLinkedRoom } from '../bundle';
import { draftRoomPath } from '../paths';
import { rosterRowsFromPlayers, rosterRowsToCsv, validateRosterRows } from '../rosterTable';
import { saveDraftSession } from '../session';

const STEPS = ['Roster', 'Teams', 'Order'];

function defaultTeams(count) {
  return Array.from({ length: count }, (_, index) => `Team ${index + 1}`);
}

export default function NewDraftPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromCombine = searchParams.get('source') === 'combine';
  const [step, setStep] = useState(0);
  const [draftName, setDraftName] = useState('Youth League Draft');
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState('');
  const [csvErrors, setCsvErrors] = useState([]);
  const [singleDivision, setSingleDivision] = useState('');
  const [teamCount, setTeamCount] = useState(4);
  const [teamNames, setTeamNames] = useState(defaultTeams(4));
  const [draftType, setDraftType] = useState('snake');
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [combineNote, setCombineNote] = useState('');
  const [missingSnapshot, setMissingSnapshot] = useState(false);
  const [combineMeta, setCombineMeta] = useState(null);

  useEffect(() => {
    if (!fromCombine) return;
    const snapshot = readCombineSnapshot();
    const players = snapshot?.players || [];
    if (!snapshot || players.length === 0) {
      setMissingSnapshot(true);
      setCombineMeta(null);
      setCombineNote('');
      return;
    }
    setMissingSnapshot(false);
    setCombineMeta(snapshot);
    setRows(rosterRowsFromPlayers(players));
    setDraftName(snapshot.event_name ? `${snapshot.event_name} Draft` : 'Youth League Draft');
    setCombineNote(`Roster from Combine: ${snapshot.event_name || 'Combine'}, ${players.length} players.`);
  }, [fromCombine]);

  const validation = useMemo(
    () => validateRosterRows(rows, { singleDivision }),
    [rows, singleDivision],
  );

  const updateTeamCount = (count) => {
    const nextCount = Math.min(16, Math.max(2, Number(count) || 2));
    setTeamCount(nextCount);
    setTeamNames((current) => {
      const next = defaultTeams(nextCount);
      current.forEach((name, index) => {
        if (index < nextCount && name) next[index] = name;
      });
      return next;
    });
  };

  const canContinueRoster = Boolean(validation.ok);
  const canContinueTeams = teamNames.every((name) => name.trim());
  const usingCombineImport = Boolean(fromCombine && combineMeta && !missingSnapshot);

  const createRoom = async () => {
    if (!validation.ok) {
      setError('Fix the roster before creating the room.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const room = await createDraftRoom({
        name: draftName.trim() || 'Youth League Draft',
        source: usingCombineImport ? 'combine' : 'standalone',
        event_id: usingCombineImport ? combineMeta.event_id || null : null,
        league_id: usingCombineImport ? combineMeta.league_id || null : null,
        draft_type: draftType,
        pick_timer_seconds: Number(timerSeconds) || 0,
        teams: teamNames.map((name) => name.trim()),
      });
      const roomId = room.id || room.room_id;
      const token = room.commissioner_token || room.token;
      if (usingCombineImport) {
        await importDraftCombine(
          roomId,
          {
            event_id: combineMeta.event_id || null,
            league_id: combineMeta.league_id || null,
            players: validation.players.map((player) => ({
              id: player.source_id || player.id,
              name: player.name,
              division: player.division,
              rank: player.rank,
              score: player.score,
              sibling_group: player.sibling_group,
              coach_kid_team: player.coach_kid_team,
              buddy_request: player.buddy_request,
              notes: player.notes,
            })),
          },
          token,
        );
        if (combineMeta.event_id) {
          saveLinkedRoom(combineMeta.event_id, roomId);
        }
      } else {
        await importDraftCsv(
          roomId,
          {
            csv_text: rosterRowsToCsv(rows, { singleDivision }),
            players: validation.players,
            single_division: singleDivision.trim() || null,
          },
          token,
        );
      }
      saveDraftSession(roomId, {
        token,
        role: 'commissioner',
        join_code: room.join_code,
      });
      navigate(draftRoomPath(roomId));
    } catch (err) {
      setError(draftErrorMessage(err, 'Could not create the draft room.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DraftShell title="Create a draft room" subtitle="Upload a roster and set the pick order. Combine records are not required.">
      <div className="mb-4 flex flex-wrap gap-2">
        {STEPS.map((label, index) => (
          <div
            key={label}
            className={`rounded-lg px-3 py-2 text-sm font-semibold ${
              index === step ? 'bg-brand-primary text-white' : 'bg-white text-slate-700'
            }`}
          >
            {index + 1}. {label}
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        {step === 0 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-800">
              Draft name
              <input
                value={draftName}
                onChange={(event) => setDraftName(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>

            {combineNote ? (
              <p className="text-sm font-semibold text-slate-800" data-testid="combine-roster-note">
                {combineNote}
              </p>
            ) : null}
            {missingSnapshot ? (
              <p className="text-sm text-slate-700" data-testid="missing-combine-snapshot">
                No Combine roster was found. Upload a CSV or add players manually.
              </p>
            ) : null}

            <RosterBuilder
              rows={rows}
              setRows={setRows}
              singleDivision={singleDivision}
              setSingleDivision={setSingleDivision}
              validation={validation}
              csvErrors={csvErrors}
              fileName={fileName}
              onCsvText={(_text, name, csvValidation) => {
                setFileName(name);
                setCsvErrors(csvValidation?.ok ? [] : csvValidation?.errors || []);
                setError('');
              }}
            />
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-800">
              Number of teams
              <input
                type="number"
                min="2"
                max="16"
                value={teamCount}
                onChange={(event) => updateTeamCount(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {teamNames.map((name, index) => (
                <label key={`team-${index}`} className="block text-sm font-semibold text-slate-800">
                  Team {index + 1}
                  <input
                    value={name}
                    onChange={(event) => {
                      const next = [...teamNames];
                      next[index] = event.target.value;
                      setTeamNames(next);
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <fieldset>
              <legend className="text-sm font-semibold text-slate-800">Pick order</legend>
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                <DraftButton
                  variant={draftType === 'snake' ? 'primary' : 'neutral'}
                  onClick={() => setDraftType('snake')}
                >
                  Snake
                </DraftButton>
                <DraftButton
                  variant={draftType === 'linear' ? 'primary' : 'neutral'}
                  onClick={() => setDraftType('linear')}
                >
                  Linear
                </DraftButton>
              </div>
            </fieldset>
            <label className="block text-sm font-semibold text-slate-800">
              Pick timer in seconds
              <input
                type="number"
                min="0"
                value={timerSeconds}
                onChange={(event) => setTimerSeconds(event.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>
            <p className="text-sm text-slate-600">Set the timer to 0 to leave it off.</p>
          </div>
        )}

        {error ? <p className="mt-4 text-sm text-red-700">{error}</p> : null}

        <div className="mt-6 flex flex-col gap-2 sm:flex-row">
          {step > 0 ? (
            <DraftButton variant="neutral" onClick={() => setStep(step - 1)}>
              Back
            </DraftButton>
          ) : null}
          {step < 2 ? (
            <DraftButton
              onClick={() => setStep(step + 1)}
              disabled={(step === 0 && !canContinueRoster) || (step === 1 && !canContinueTeams)}
            >
              Continue
            </DraftButton>
          ) : (
            <DraftButton onClick={createRoom} disabled={busy} data-testid="create-draft-room">
              {busy ? 'Creating room' : 'Create draft room'}
            </DraftButton>
          )}
        </div>
      </div>
    </DraftShell>
  );
}
