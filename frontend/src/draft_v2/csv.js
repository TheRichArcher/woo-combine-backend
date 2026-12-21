/**
 * RFC-4180 CSV helpers and standalone roster validation for Woo Draft.
 */

const PLAYER_NAME_ALIASES = [
  'player name',
  'player_name',
  'name',
  'athlete name',
  'participant name',
];

const FIRST_NAME_ALIASES = [
  'first name',
  'first_name',
  'player first name',
  'player_first_name',
  'firstname',
];

const LAST_NAME_ALIASES = [
  'last name',
  'last_name',
  'player last name',
  'player_last_name',
  'lastname',
];

const DIVISION_ALIASES = [
  'division',
  'division name',
  'division_name',
  'age group',
  'age_group',
  'program',
];

const RANK_ALIASES = ['rank', 'score', 'rank/score', 'rank_score', 'composite score', 'composite_score'];
const SIBLING_ALIASES = ['sibling_group', 'sibling group', 'siblings', 'sibling'];
const COACH_KID_ALIASES = ['coach_kid_team', 'coach kid team', 'coach kid', 'coach_kid'];
const BUDDY_ALIASES = ['buddy_request', 'buddy request', 'buddy', 'buddy name'];
const NOTES_ALIASES = ['notes', 'note', 'comments'];

export function normalizeHeader(header) {
  return String(header || '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[_/]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function headerMatches(header, aliases) {
  const normalized = normalizeHeader(header);
  return aliases.some((alias) => normalized === normalizeHeader(alias));
}

export function parseCsv(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }

    if (char === ',') {
      row.push(field);
      field = '';
      continue;
    }

    if (char === '\n' || char === '\r') {
      if (char === '\r' && next === '\n') {
        i += 1;
      }
      row.push(field);
      field = '';
      if (row.some((value) => String(value).trim() !== '')) {
        rows.push(row);
      }
      row = [];
      continue;
    }

    field += char;
  }

  if (inQuotes) {
    throw new Error('CSV has an unclosed quoted field');
  }

  if (field !== '' || row.length > 0) {
    row.push(field);
    if (row.some((value) => String(value).trim() !== '')) {
      rows.push(row);
    }
  }

  if (rows.length === 0) {
    return { headers: [], records: [] };
  }

  const headers = rows[0].map((header) => String(header || '').trim());
  const records = rows.slice(1).map((values) => {
    const record = {};
    headers.forEach((header, index) => {
      record[header] = values[index] === undefined || values[index] === null ? '' : String(values[index]).trim();
    });
    return record;
  });

  return { headers, records };
}

export function escapeCsvField(value) {
  const text = value === undefined || value === null ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvField).join(',')];
  rows.forEach((row) => {
    const values = headers.map((header) => {
      if (Array.isArray(row)) {
        return row[headers.indexOf(header)];
      }
      return row[header];
    });
    lines.push(values.map(escapeCsvField).join(','));
  });
  return `${lines.join('\r\n')}\r\n`;
}

function findHeader(headers, aliases) {
  return headers.find((header) => headerMatches(header, aliases)) || null;
}

export function mapRosterColumns(headers) {
  return {
    playerName: findHeader(headers, PLAYER_NAME_ALIASES),
    firstName: findHeader(headers, FIRST_NAME_ALIASES),
    lastName: findHeader(headers, LAST_NAME_ALIASES),
    division: findHeader(headers, DIVISION_ALIASES),
    rank: findHeader(headers, RANK_ALIASES),
    siblingGroup: findHeader(headers, SIBLING_ALIASES),
    coachKidTeam: findHeader(headers, COACH_KID_ALIASES),
    buddyRequest: findHeader(headers, BUDDY_ALIASES),
    notes: findHeader(headers, NOTES_ALIASES),
  };
}

function readPlayerName(record, mapping) {
  if (mapping.playerName && record[mapping.playerName]) {
    return record[mapping.playerName].trim();
  }
  const first = mapping.firstName ? record[mapping.firstName] : '';
  const last = mapping.lastName ? record[mapping.lastName] : '';
  return `${first || ''} ${last || ''}`.trim();
}

export function validateRosterCsv(text, options = {}) {
  const errors = [];
  const warnings = [];
  let parsed;

  try {
    parsed = parseCsv(text);
  } catch (err) {
    return {
      ok: false,
      errors: [err.message || 'Could not read this CSV file'],
      warnings,
      mapping: {},
      players: [],
      preview: [],
      headers: [],
    };
  }

  const { headers, records } = parsed;
  if (headers.length === 0) {
    errors.push('The file is empty. Upload a CSV with a header row.');
  }

  const mapping = mapRosterColumns(headers);
  const hasName = Boolean(mapping.playerName || (mapping.firstName && mapping.lastName));
  if (headers.length > 0 && !hasName) {
    errors.push('Missing required column: player name. SportsConnect files can use Player First Name and Player Last Name.');
  }

  const singleDivision = String(options.singleDivision || '').trim();
  if (headers.length > 0 && !mapping.division && !singleDivision) {
    errors.push('Missing required column: division. Add a division column or enter one division for this upload.');
  }

  const players = [];
  records.forEach((record, index) => {
    const name = readPlayerName(record, mapping);
    const division = mapping.division ? record[mapping.division] : singleDivision;
    if (!name) {
      errors.push(`Row ${index + 2} is missing a player name.`);
      return;
    }
    if (!division) {
      errors.push(`Row ${index + 2} is missing a division.`);
      return;
    }

    const rankRaw = mapping.rank ? record[mapping.rank] : '';
    let rank = null;
    let score = null;
    if (rankRaw) {
      const numeric = Number(rankRaw);
      if (Number.isNaN(numeric)) {
        warnings.push(`Row ${index + 2} has a rank or score that is not a number.`);
      } else if (mapping.rank && normalizeHeader(mapping.rank) === 'rank') {
        rank = numeric;
      } else {
        score = numeric;
        rank = numeric;
      }
    }

    players.push({
      name,
      division,
      rank,
      score,
      sibling_group: mapping.siblingGroup ? record[mapping.siblingGroup] : '',
      coach_kid_team: mapping.coachKidTeam ? record[mapping.coachKidTeam] : '',
      buddy_request: mapping.buddyRequest ? record[mapping.buddyRequest] : '',
      notes: mapping.notes ? record[mapping.notes] : '',
    });
  });

  if (records.length === 0 && headers.length > 0) {
    errors.push('The CSV has headers but no player rows.');
  }

  return {
    ok: errors.length === 0 && players.length > 0,
    errors,
    warnings,
    mapping,
    players,
    preview: players.slice(0, 8),
    headers,
  };
}

export function buildRosterExportRows(room) {
  const teams = room?.teams || [];
  const rows = [];
  teams.forEach((team) => {
    const picks = team.players || team.picks || [];
    picks.forEach((player, index) => {
      rows.push({
        team: team.name || '',
        pick: player.pick_number || index + 1,
        player_name: player.name || player.player_name || '',
        division: player.division || '',
        rank: player.rank ?? '',
        score: player.score ?? '',
        sibling_group: player.sibling_group || '',
        notes: player.notes || '',
      });
    });
  });
  return rows;
}

export const ROSTER_EXPORT_HEADERS = [
  'team',
  'pick',
  'player_name',
  'division',
  'rank',
  'score',
  'sibling_group',
  'notes',
];

export function exportRoomRosterCsv(room) {
  return toCsv(ROSTER_EXPORT_HEADERS, buildRosterExportRows(room));
}

export function downloadTextFile(filename, text, mimeType = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
