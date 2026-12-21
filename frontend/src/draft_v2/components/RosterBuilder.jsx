import React, { useRef, useState } from 'react';
import DraftButton from './DraftButton';
import { emptyRosterRow, parsePastedRoster, rosterRowsFromCsv } from '../rosterTable';

const FIELD_CLASS = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

const COLUMNS = [
  { key: 'name', label: 'Player Name' },
  { key: 'division', label: 'Division' },
  { key: 'rank', label: 'Rank or Score' },
  { key: 'sibling_group', label: 'Sibling Group' },
  { key: 'coach_kid_team', label: 'Coach-Kid Team' },
  { key: 'buddy_request', label: 'Buddy Request' },
  { key: 'notes', label: 'Notes' },
];

export default function RosterBuilder({
  rows,
  setRows,
  singleDivision,
  setSingleDivision,
  validation,
  csvErrors,
  fileName,
  onCsvText,
}) {
  const fileRef = useRef(null);
  const [pendingCsv, setPendingCsv] = useState(null);
  const showTable = rows.length > 0;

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

  const applyCsv = (text, name, mode) => {
    const parsed = rosterRowsFromCsv(text, { singleDivision });
    onCsvText(text, name, parsed.validation);
    if (!parsed.validation.ok) {
      if (mode !== 'add') {
        setRows([]);
      }
      return;
    }
    if (mode === 'add') {
      setRows((current) => [...current.filter((row) => row.name || row.division), ...parsed.rows]);
      return;
    }
    setRows(parsed.rows);
  };

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const text = await readFileText(file);
    const hasExisting = rows.some((row) => String(row.name || '').trim() || String(row.division || '').trim());
    if (hasExisting) {
      setPendingCsv({ text, name: file.name });
      return;
    }
    applyCsv(text, file.name, 'replace');
  };

  const updateCell = (index, key, value) => {
    setRows((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, [key]: value } : row)));
  };

  const addRow = () => {
    setRows((current) => [...current, emptyRosterRow()]);
  };

  const removeRow = (index) => {
    setRows((current) => current.filter((_, rowIndex) => rowIndex !== index));
  };

  const handlePaste = (event) => {
    const text = event.clipboardData?.getData('text') || '';
    if (!text || (!text.includes('\n') && !text.includes('\t') && !text.includes(','))) {
      return;
    }
    const pasted = parsePastedRoster(text);
    if (pasted.length === 0) return;
    event.preventDefault();
    setRows((current) => {
      const kept = current.filter((row) => String(row.name || '').trim() || String(row.division || '').trim());
      return [...kept, ...pasted];
    });
  };

  return (
    <div className="space-y-4 overflow-x-hidden" onPaste={handlePaste} data-testid="roster-builder">
      <div className="flex flex-col gap-2 sm:flex-row">
        <DraftButton type="button" onClick={() => fileRef.current?.click()}>
          Upload CSV
        </DraftButton>
        <DraftButton
          type="button"
          variant="neutral"
          onClick={() => {
            if (rows.length === 0) setRows([emptyRosterRow()]);
          }}
        >
          Add players manually
        </DraftButton>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleFile}
        data-testid="roster-csv-input"
        className="block w-full max-w-full text-sm"
      />
      {fileName ? <p className="text-sm text-slate-600">Selected file: {fileName}</p> : null}

      <label className="block text-sm font-semibold text-slate-800">
        Single division for this upload
        <input
          value={singleDivision}
          onChange={(event) => setSingleDivision(event.target.value)}
          placeholder="If the roster has no division"
          className={FIELD_CLASS}
        />
      </label>

      <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
        <p className="font-semibold">Required columns</p>
        <p>player name, and division unless you enter one division above.</p>
        <p className="mt-2 font-semibold">Optional columns</p>
        <p>rank or score, sibling_group, coach_kid_team, buddy_request, notes.</p>
        <p className="mt-2">SportsConnect files with Player First Name, Player Last Name, and Division are accepted.</p>
      </div>

      {pendingCsv ? (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="csv-replace-prompt">
          <p className="text-sm font-semibold text-slate-800">Replace the current roster or add to it?</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <DraftButton
              type="button"
              onClick={() => {
                applyCsv(pendingCsv.text, pendingCsv.name, 'replace');
                setPendingCsv(null);
              }}
            >
              Replace roster
            </DraftButton>
            <DraftButton
              type="button"
              variant="neutral"
              onClick={() => {
                applyCsv(pendingCsv.text, pendingCsv.name, 'add');
                setPendingCsv(null);
              }}
            >
              Add to roster
            </DraftButton>
          </div>
        </div>
      ) : null}

      {csvErrors.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-red-700" data-testid="csv-errors">
          {csvErrors.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}

      {showTable ? (
        <div className="space-y-3">
          {rows.map((row, index) => (
            <div key={row.id} className="rounded-lg border border-slate-200 p-3" data-testid={`roster-row-${index}`}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {COLUMNS.map((column) => (
                  <label key={column.key} className="block text-sm font-semibold text-slate-800">
                    {column.label}
                    <input
                      value={row[column.key] ?? ''}
                      onChange={(event) => updateCell(index, column.key, event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && index === rows.length - 1) {
                          event.preventDefault();
                          addRow();
                        }
                      }}
                      aria-label={`${column.label} row ${index + 1}`}
                      data-testid={`roster-${column.key}-${index}`}
                      className={FIELD_CLASS}
                    />
                  </label>
                ))}
              </div>
              {validation.rowErrors[index] ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-red-700" data-testid={`roster-row-error-${index}`}>
                  {validation.rowErrors[index].map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : null}
              <DraftButton type="button" variant="danger" className="mt-3 w-full sm:w-auto" onClick={() => removeRow(index)}>
                Remove
              </DraftButton>
            </div>
          ))}

          <DraftButton type="button" variant="neutral" onClick={addRow}>
            Add player
          </DraftButton>
        </div>
      ) : null}

      {validation.players.length > 0 && validation.errors.length === 0 ? (
        <p className="text-sm font-semibold text-emerald-800" data-testid="csv-ok">
          {validation.players.length} players ready for this draft.
        </p>
      ) : null}

      {validation.warnings.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-amber-800">
          {validation.warnings.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
