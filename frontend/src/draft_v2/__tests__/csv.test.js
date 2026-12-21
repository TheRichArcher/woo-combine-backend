import {
  escapeCsvField,
  exportRoomRosterCsv,
  parseCsv,
  toCsv,
  validateRosterCsv,
} from '../csv';

describe('draft v2 CSV helpers', () => {
  it('validates a plain roster CSV with player name and division', () => {
    const csv = 'player name,division,rank\nAlex Kim,U10,1\nJordan Lee,U10,2\n';
    const result = validateRosterCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.players).toHaveLength(2);
    expect(result.players[0].name).toBe('Alex Kim');
    expect(result.mapping.division).toBe('division');
  });

  it('accepts SportsConnect first and last name columns', () => {
    const csv = 'Player First Name,Player Last Name,Division\nSam,Patel,U12\n';
    const result = validateRosterCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.players[0].name).toBe('Sam Patel');
  });

  it('requires division unless a single division is provided', () => {
    const csv = 'player name\nRiley Chen\n';
    const missing = validateRosterCsv(csv);
    expect(missing.ok).toBe(false);
    expect(missing.errors.join(' ')).toMatch(/division/i);

    const withDivision = validateRosterCsv(csv, { singleDivision: 'U8' });
    expect(withDivision.ok).toBe(true);
    expect(withDivision.players[0].division).toBe('U8');
  });

  it('rejects a CSV that is missing player name columns', () => {
    const csv = 'division,rank\nU10,1\n';
    const result = validateRosterCsv(csv);
    expect(result.ok).toBe(false);
    expect(result.errors.join(' ')).toMatch(/player name/i);
  });

  it('parses quoted commas and escaped quotes', () => {
    const csv = 'player name,division,notes\n"Kim, Alex",U10,"Said ""hello"""\n';
    const parsed = parseCsv(csv);
    expect(parsed.records[0]['player name']).toBe('Kim, Alex');
    expect(parsed.records[0].notes).toBe('Said "hello"');
  });

  it('quotes RFC-4180 fields and uses real CRLF line breaks', () => {
    expect(escapeCsvField('Kim, Alex')).toBe('"Kim, Alex"');
    expect(escapeCsvField('Said "hello"')).toBe('"Said ""hello"""');

    const csv = toCsv(['team', 'player_name'], [{ team: 'Hawks', player_name: 'Kim, Alex' }]);
    expect(csv).toContain('\r\n');
    expect(csv.includes('\\n')).toBe(false);
    expect(csv).toContain('"Kim, Alex"');
  });

  it('exports completed room rosters with quoted names', () => {
    const csv = exportRoomRosterCsv({
      teams: [
        {
          name: 'Hawks',
          players: [{ name: 'Kim, Alex', division: 'U10', rank: 1 }],
        },
      ],
    });
    expect(csv.startsWith('team,pick,player_name')).toBe(true);
    expect(csv).toContain('"Kim, Alex"');
    expect(csv.includes('\\n')).toBe(false);
  });
});
