import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { api, createReadyRoom, seedInfo } from './helpers.js';

async function finishAndExport(room) {
  const token = room.commissioner_token;
  let state = (await api(`/api/draft-v2/rooms/${room.id}/start`, { method: 'POST', token })).data;
  while (state.room.status === 'LIVE') {
    const next = state.athletes.find((athlete) => athlete.status === 'AVAILABLE');
    if (!next) break;
    const picked = await api(`/api/draft-v2/rooms/${room.id}/picks`, {
      method: 'POST',
      token,
      body: { athlete_id: next.id },
    });
    expect(picked.status).toBe(200);
    state = picked.data;
  }
  const completed = await api(`/api/draft-v2/rooms/${room.id}/complete`, { method: 'POST', token });
  expect(completed.data.room.status).toBe('COMPLETED');
  const exported = await api(`/api/draft-v2/rooms/${room.id}/export.csv`, { token });
  expect(exported.status).toBe(200);
  expect(exported.text.includes('\\n')).toBeFalsy();
  expect(exported.text.includes('\n')).toBeTruthy();
  return exported.text;
}

test.describe('CSV round trips and combine isolation', () => {
  test('standalone CSV upload to export', async () => {
    const room = await createReadyRoom({
      teamCount: 2,
      csv: 'player name,division,rank,sibling_group,coach_kid_team,buddy_request,notes\nPat Lee,U10,10,,,,\nChris Ng,U10,9,,,,\n',
    });
    const csv = await finishAndExport(room);
    expect(csv).toContain('Pat Lee');
    expect(csv).toContain('Chris Ng');
  });

  test('combined locked snapshot import to export', async () => {
    const seed = seedInfo();
    const login = await fetch(
      'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 PlaywrightProof' },
        body: JSON.stringify({
          email: seed.email,
          password: seed.password,
          returnSecureToken: true,
        }),
      },
    );
    const authBody = await login.json();
    expect(login.ok).toBeTruthy();

    const lock = await fetch(
      `http://127.0.0.1:8000/api/leagues/${seed.league_id}/events/${seed.event_id}/lock`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authBody.idToken}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 PlaywrightProof',
        },
        body: JSON.stringify({ isLocked: true }),
      },
    );
    expect(lock.status).toBe(200);

    const roomResp = await api('/api/draft-v2/rooms', {
      method: 'POST',
      body: {
        name: 'Combined Proof Draft',
        source: 'combine',
        draft_type: 'snake',
        pick_timer_seconds: 0,
        teams: ['Team 1', 'Team 2'],
      },
    });
    expect(roomResp.status).toBe(200);
    const room = roomResp.data;
    const imported = await api(`/api/draft-v2/rooms/${room.id}/import-combine`, {
      method: 'POST',
      token: room.commissioner_token,
      body: {
        event_id: seed.event_id,
        locked: true,
        division: 'U10',
        players: seed.players.map((player, index) => ({
          id: player.id,
          name: player.name,
          division: 'U10',
          rank: index + 1,
        })),
      },
    });
    expect(imported.status).toBe(200);
    const csv = await finishAndExport(room);
    expect(csv).toContain('Alex Kim');
  });

  test('combine core stays up when draft module is disabled', async () => {
    const root = new URL('../..', import.meta.url).pathname;
    const child = spawn(
      `${root}/.venv/bin/uvicorn`,
      ['backend.main:app', '--host', '127.0.0.1', '--port', '8001'],
      {
        env: {
          ...process.env,
          DRAFT_MODULE_ENABLED: 'false',
          DRAFT_DATABASE_URL: 'postgresql://woo:woo@127.0.0.1:1/woo_draft',
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
          FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
          FIREBASE_PROJECT_ID: 'demo-woo-combine',
          GOOGLE_CLOUD_PROJECT: 'demo-woo-combine',
          PYTHONPATH: new URL('../..', import.meta.url).pathname,
        },
        stdio: 'ignore',
      },
    );
    try {
      let healthy = false;
      for (let i = 0; i < 40; i += 1) {
        try {
          const health = await fetch('http://127.0.0.1:8001/health', {
            headers: { 'User-Agent': 'Mozilla/5.0 PlaywrightProof' },
          });
          if (health.status === 200) {
            healthy = true;
            break;
          }
        } catch {
          // wait for boot
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(healthy).toBeTruthy();
      const draft = await fetch('http://127.0.0.1:8001/api/draft-v2/health', {
        headers: { 'User-Agent': 'Mozilla/5.0 PlaywrightProof' },
      });
      expect(draft.status).toBe(503);
      const apiHealth = await fetch('http://127.0.0.1:8001/api/health', {
        headers: { 'User-Agent': 'Mozilla/5.0 PlaywrightProof' },
      });
      expect(apiHealth.status).toBe(200);
    } finally {
      child.kill('SIGTERM');
    }
  });
});
