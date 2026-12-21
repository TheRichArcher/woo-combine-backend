import { toCsv, validateRosterCsv } from './csv';

export const ROSTER_CSV_HEADERS = [
  'player name',
  'division',
  'rank',
  'sibling_group',
  'coach_kid_team',
  'buddy_request',
  'notes',
];

let rowSeq = 0;

export function emptyRosterRow(overrides = {}) {
  rowSeq += 1;
  return {
    id: overrides.id || `row-${rowSeq}`,
    name: overrides.name || '',
    division: overrides.division || '',
    rank: overrides.rank ?? '',
    sibling_group: overrides.sibling_group || '',
    coach_kid_team: overrides.coach_kid_team || '',
    buddy_request: overrides.buddy_request || '',
    notes: overrides.notes || '',
    source_id: overrides.source_id || overrides.id || '',
  };
}

export function isBlankRosterRow(row) {
  if (!row) return true;
  return ![
    row.name,
    row.division,
    row.rank,
    row.sibling_group,
    row.coach_kid_team,
    row.buddy_request,
    row.notes,
  ].some((value) => String(value || '').trim());
}

export function rosterRowsFromPlayers(players = []) {
  return players.map((player) =>
    emptyRosterRow({
      name: player.name || '',
      division: player.division || '',
      rank: player.rank ?? player.score ?? '',
      sibling_group: player.sibling_group || '',
      coach_kid_team: player.coach_kid_team || '',
      buddy_request: player.buddy_request || '',
      notes: player.notes || '',
      source_id: player.source_id || player.id || '',
    }),
  );
}

export function rosterRowsFromCsv(text, options = {}) {
  const validation = validateRosterCsv(text, options);
  return {
    validation,
    rows: rosterRowsFromPlayers(validation.players || []),
  };
}

function splitPasteLine(line) {
  if (line.includes('\t')) {
    return line.split('\t').map((part) => part.trim());
  }
  return line.split(',').map((part) => part.trim());
}

export function parsePastedRoster(text) {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const first = splitPasteLine(lines[0]).map((part) => part.toLowerCase());
  const looksLikeHeader =
    first.some((part) => part.includes('player') || part === 'name') &&
    (first.some((part) => part.includes('division')) || first.length > 1);
  const dataLines = looksLikeHeader ? lines.slice(1) : lines;

  return dataLines.map((line) => {
    const parts = splitPasteLine(line);
    return emptyRosterRow({
      name: parts[0] || '',
      division: parts[1] || '',
      rank: parts[2] || '',
      sibling_group: parts[3] || '',
      coach_kid_team: parts[4] || '',
      buddy_request: parts[5] || '',
      notes: parts[6] || '',
    });
  });
}

export function validateRosterRows(rows = [], options = {}) {
  const errors = [];
  const warnings = [];
  const rowErrors = {};
  const players = [];
  const singleDivision = String(options.singleDivision || '').trim();
  const seen = new Map();

  rows.forEach((row, index) => {
    if (isBlankRosterRow(row)) return;

    const name = String(row.name || '').trim();
    const division = String(row.division || '').trim() || singleDivision;
    const messages = [];

    if (!name) {
      messages.push('Player Name is required.');
    }
    if (!division) {
      messages.push('Division is required unless a single division is filled.');
    }

    if (messages.length > 0) {
      rowErrors[index] = messages;
      messages.forEach((message) => errors.push(`Row ${index + 1}: ${message}`));
      return;
    }

    const duplicateKey = `${name.toLowerCase()}::${division.toLowerCase()}`;
    if (seen.has(duplicateKey)) {
      warnings.push(`Duplicate name in ${division}: ${name}.`);
    } else {
      seen.set(duplicateKey, index);
    }

    const rankRaw = String(row.rank ?? '').trim();
    let rank = null;
    if (rankRaw) {
      const numeric = Number(rankRaw);
      if (Number.isNaN(numeric)) {
        warnings.push(`Row ${index + 1} has a rank or score that is not a number.`);
      } else {
        rank = numeric;
      }
    }

    players.push({
      name,
      division,
      rank,
      score: rank,
      sibling_group: String(row.sibling_group || '').trim(),
      coach_kid_team: String(row.coach_kid_team || '').trim(),
      buddy_request: String(row.buddy_request || '').trim(),
      notes: String(row.notes || '').trim(),
      source_id: String(row.source_id || '').trim(),
      id: String(row.source_id || '').trim(),
    });
  });

  return {
    ok: errors.length === 0 && players.length > 0,
    errors,
    warnings,
    rowErrors,
    players,
  };
}

export function rosterRowsToCsv(rows = [], options = {}) {
  const validation = validateRosterRows(rows, options);
  const csvRows = validation.players.map((player) => ({
    'player name': player.name,
    division: player.division,
    rank: player.rank ?? '',
    sibling_group: player.sibling_group,
    coach_kid_team: player.coach_kid_team,
    buddy_request: player.buddy_request,
    notes: player.notes,
  }));
  return toCsv(ROSTER_CSV_HEADERS, csvRows);
}
