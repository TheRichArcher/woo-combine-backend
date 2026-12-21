import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import DraftButton from '../components/DraftButton';
import DraftShell from '../components/DraftShell';
import { createDraftRoom, draftErrorMessage, importDraftCsv } from '../api';
import { validateRosterCsv } from '../csv';
import { saveDraftSession } from '../session';

const STEPS = ['Roster', 'Teams', 'Order'];

function defaultTeams(count) {
  return Array.from({ length: count }, (_, index) => `Team ${index + 1}`);
}

export default function NewDraftPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [draftName, setDraftName] = useState('Youth League Draft');
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [singleDivision, setSingleDivision] = useState('');
  const [teamCount, setTeamCount] = useState(4);
  const [teamNames, setTeamNames] = useState(defaultTeams(4));
  const [draftType, setDraftType] = useState('snake');
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const validation = useMemo(
    () => (csvText ? validateRosterCsv(csvText, { singleDivision }) : null),
    [csvText, singleDivision],
  );

  const readFileText = (file) => {
    if (file && typeof file.text === 'function') {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('Could not read the CSV file'));
      reader.readAsText(file);
    });
  };

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await readFileText(file);
    setFileName(file.name);
    setCsvText(text);
    setError('');
  };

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

  const canContinueRoster = Boolean(validation?.ok);
  const canContinueTeams = teamNames.every((name) => name.trim());

  const createRoom = async () => {
    if (!validation?.ok) {
      setError('Fix the roster CSV before creating the room.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const room = await createDraftRoom({
        name: draftName.trim() || 'Youth League Draft',
        source: 'standalone',
        draft_type: draftType,
        pick_timer_seconds: Number(timerSeconds) || 0,
        teams: teamNames.map((name) => name.trim()),
      });
      const roomId = room.id || room.room_id;
      const token = room.commissioner_token || room.token;
      await importDraftCsv(
        roomId,
        {
          csv_text: csvText,
          players: validation.players,
          single_division: singleDivision.trim() || null,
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

            <label className="block text-sm font-semibold text-slate-800">
              Roster CSV
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={handleFile}
                data-testid="roster-csv-input"
                className="mt-1 block w-full text-sm"
              />
            </label>
            {fileName ? <p className="text-sm text-slate-600">Selected file: {fileName}</p> : null}

            <label className="block text-sm font-semibold text-slate-800">
              Single division for this upload
              <input
                value={singleDivision}
                onChange={(event) => setSingleDivision(event.target.value)}
                placeholder="Use this when the CSV has no division column"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </label>

            <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
              <p className="font-semibold">Required columns</p>
              <p>player name, and division unless you enter one division above.</p>
              <p className="mt-2 font-semibold">Optional columns</p>
              <p>rank or score, sibling_group, coach_kid_team, buddy_request, notes.</p>
              <p className="mt-2">SportsConnect files with Player First Name, Player Last Name, and Division are accepted.</p>
            </div>

            {validation ? (
              <div>
                {validation.errors.length > 0 ? (
                  <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-red-700" data-testid="csv-errors">
                    {validation.errors.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mb-3 text-sm font-semibold text-emerald-800" data-testid="csv-ok">
                    {validation.players.length} players ready for this draft.
                  </p>
                )}
                {validation.warnings.length > 0 ? (
                  <ul className="mb-3 list-disc space-y-1 pl-5 text-sm text-amber-800">
                    {validation.warnings.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                ) : null}
                {validation.preview.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="min-w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-slate-200">
                          <th className="py-2 pr-3">Player</th>
                          <th className="py-2 pr-3">Division</th>
                          <th className="py-2 pr-3">Rank</th>
                        </tr>
                      </thead>
                      <tbody>
                        {validation.preview.map((player) => (
                          <tr key={`${player.name}-${player.division}`} className="border-b border-slate-100">
                            <td className="py-2 pr-3">{player.name}</td>
                            <td className="py-2 pr-3">{player.division}</td>
                            <td className="py-2 pr-3">{player.rank ?? ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ) : null}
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
