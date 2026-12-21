import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import {
  api,
  connectDraftSocket,
  createReadyRoom,
  percentile,
  rosterCsv,
} from './helpers.js';

async function runConcurrentDraft(teamCount) {
  const csv = rosterCsv(teamCount, 4);
  const room = await createReadyRoom({ teamCount, csv, timer: 0 });
  const token = room.commissioner_token;
  const sockets = [];
  const coachTokens = [];

  const listed = await api('/api/draft-v2/join', {
    method: 'POST',
    body: { join_code: room.join_code },
  });
  expect(listed.status).toBe(200);
  for (const team of listed.data.teams) {
    const joined = await api('/api/draft-v2/join', {
      method: 'POST',
      body: { join_code: room.join_code, team_id: team.id, display_name: `Coach ${team.name}` },
    });
    expect(joined.status).toBe(200);
    coachTokens.push({ teamId: team.id, token: joined.data.token });
    const sock = connectDraftSocket(room.id, joined.data.token);
    await sock.opened;
    sockets.push(sock);
  }

  await api('/api/draft-v2/proof/metrics/reset', { method: 'POST' });
  const started = await api(`/api/draft-v2/rooms/${room.id}/start`, {
    method: 'POST',
    token,
  });
  expect(started.status).toBe(200);

  const latencies = [];
  let state = started.data;
  while (state.room.status === 'LIVE') {
    const available = state.athletes.filter((athlete) => athlete.status === 'AVAILABLE');
    if (!available.length) break;
    const onClock = state.on_clock_team_id;
    const coach = coachTokens.find((item) => item.teamId === onClock);
    const athlete = available[0];
    const before = sockets[0].messages.length;
    const t0 = Date.now();
    const picked = await api(`/api/draft-v2/rooms/${room.id}/picks`, {
      method: 'POST',
      token: coach.token,
      body: { athlete_id: athlete.id, idempotency_key: `pick-${teamCount}-${athlete.id}` },
    });
    expect(picked.status).toBe(200);
    await sockets[0].waitFor(
      (payload) =>
        payload?.type === 'pick' &&
        (payload.state?.picks || []).some((pick) => pick.athlete_id === athlete.id),
    );
    latencies.push(Date.now() - t0);
    expect(sockets[0].messages.length).toBeGreaterThan(before);
    state = picked.data;
    if (state.room.status !== 'LIVE' && state.athletes.every((a) => a.status !== 'AVAILABLE')) {
      break;
    }
    if ((state.picks || []).length >= teamCount * 4) break;
  }

  const metrics = await api('/api/draft-v2/proof/metrics');
  expect(metrics.status).toBe(200);

  const raceRoom = await createReadyRoom({
    teamCount: 2,
    csv: 'player name,division\nRace A,U10\nRace B,U10\n',
  });
  await api(`/api/draft-v2/rooms/${raceRoom.id}/start`, {
    method: 'POST',
    token: raceRoom.commissioner_token,
  });
  const raceState = await api(`/api/draft-v2/rooms/${raceRoom.id}`, {
    token: raceRoom.commissioner_token,
  });
  const target = raceState.data.athletes.find((athlete) => athlete.status === 'AVAILABLE');
  const raced = await Promise.all([
    api(`/api/draft-v2/rooms/${raceRoom.id}/picks`, {
      method: 'POST',
      token: raceRoom.commissioner_token,
      body: { athlete_id: target.id },
    }),
    api(`/api/draft-v2/rooms/${raceRoom.id}/picks`, {
      method: 'POST',
      token: raceRoom.commissioner_token,
      body: { athlete_id: target.id },
    }),
  ]);
  const codes = raced.map((item) => item.status).sort();
  expect(codes).toEqual([200, 409]);
  const afterRace = await api(`/api/draft-v2/rooms/${raceRoom.id}`, {
    token: raceRoom.commissioner_token,
  });
  expect(afterRace.data.picks.filter((pick) => pick.athlete_id === target.id)).toHaveLength(1);

  sockets.forEach((sock) => sock.close());
  return {
    teamCount,
    picks: latencies.length,
    p95: percentile(latencies, 95),
    max: Math.max(...latencies),
    firestoreReads: metrics.data.firestore_reads,
  };
}

test.describe('concurrent simulated drafts', () => {
  test('8-team and 12-team latency, firestore isolation, locks, reload, complete, export', async () => {
    const eight = await runConcurrentDraft(8);
    const twelve = await runConcurrentDraft(12);
    expect(eight.p95).toBeLessThan(1000);
    expect(twelve.p95).toBeLessThan(1000);
    expect(eight.firestoreReads).toBe(0);
    expect(twelve.firestoreReads).toBe(0);

    const lockRoom = await createReadyRoom({
      teamCount: 2,
      csv: [
        'player name,division,sibling_group,coach_kid_team,rank',
        'Kid Hawks,U10,,Team 1,99',
        'Sib A,U10,G1,,90',
        'Sib B,U10,G1,,89',
        'Free 1,U10,,,80',
        'Free 2,U10,,,70',
        'Free 3,U10,,,60',
        'Free 4,U10,,,50',
        '',
      ].join('\n'),
    });
    const started = await api(`/api/draft-v2/rooms/${lockRoom.id}/start`, {
      method: 'POST',
      token: lockRoom.commissioner_token,
    });
    expect(started.status).toBe(200);
    const safe = started.data.picks.filter((pick) => pick.kind === 'safe');
    expect(safe.length).toBeGreaterThan(0);

    const sib = started.data.athletes.find((athlete) => athlete.name === 'Sib A');
    const siblingPick = await api(`/api/draft-v2/rooms/${lockRoom.id}/picks`, {
      method: 'POST',
      token: lockRoom.commissioner_token,
      body: { athlete_id: sib.id },
    });
    expect(siblingPick.status).toBe(200);
    const linked = siblingPick.data.athletes.filter((athlete) => athlete.sibling_group === 'G1');
    expect(new Set(linked.map((athlete) => athlete.drafted_team_id)).size).toBe(1);

    const undone = await api(`/api/draft-v2/rooms/${lockRoom.id}/undo`, {
      method: 'POST',
      token: lockRoom.commissioner_token,
    });
    expect(undone.status).toBe(200);
    expect(
      undone.data.athletes
        .filter((athlete) => athlete.sibling_group === 'G1')
        .every((athlete) => athlete.status === 'AVAILABLE'),
    ).toBeTruthy();

    const live = await api(`/api/draft-v2/rooms/${lockRoom.id}`, {
      token: lockRoom.commissioner_token,
    });
    const reloadSocket = connectDraftSocket(lockRoom.id, lockRoom.commissioner_token);
    await reloadSocket.opened;
    const snapshot = await reloadSocket.waitFor((payload) => payload?.type === 'state');
    expect(snapshot.payload.state.picks.length).toBe(live.data.picks.length);
    expect(snapshot.payload.state.athletes.length).toBe(live.data.athletes.length);
    reloadSocket.close();

    const completed = await api(`/api/draft-v2/rooms/${lockRoom.id}/complete`, {
      method: 'POST',
      token: lockRoom.commissioner_token,
    });
    expect(completed.status).toBe(200);
    expect(completed.data.room.status).toBe('COMPLETED');

    const exported = await api(`/api/draft-v2/rooms/${lockRoom.id}/export.csv`, {
      token: lockRoom.commissioner_token,
    });
    expect(exported.status).toBe(200);
    expect(exported.text.includes('\\n')).toBeFalsy();
    expect(exported.text.includes('\n')).toBeTruthy();

    const { ROOT } = await import('./helpers.js');
    fs.mkdirSync(`${ROOT}/.harness`, { recursive: true });
    fs.writeFileSync(
      `${ROOT}/.harness/proof-metrics.json`,
      JSON.stringify({ eight, twelve }, null, 2),
    );
  });
});
