import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const API = 'http://127.0.0.1:8000';
export const EVIDENCE = path.join(ROOT, 'docs/qa-evidence');

export function seedInfo() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, '.harness/seed.json'), 'utf8'));
}

export async function api(pathname, { method = 'GET', token, body, headers } = {}) {
  const response = await fetch(`${API}${pathname}`, {
    method,
    headers: {
      'User-Agent': 'Mozilla/5.0 PlaywrightProof',
      ...(body && !(body instanceof Uint8Array) && typeof body !== 'string'
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(token ? { Authorization: `Bearer ${token}`, 'X-Draft-Token': token } : {}),
      ...headers,
    },
    body:
      body === undefined
        ? undefined
        : typeof body === 'string' || body instanceof Uint8Array
          ? body
          : JSON.stringify(body),
  });
  const text = await response.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, text, headers: response.headers };
}

export async function login(page, seed) {
  await page.goto('/login');
  await page.getByPlaceholder('Email').fill(seed.email);
  await page.getByPlaceholder('Password').fill(seed.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForFunction(() => !window.location.pathname.includes('/login'), null, {
    timeout: 30000,
  });
}

export async function screenshot(page, name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const file = path.join(EVIDENCE, name);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index];
}

export function rosterCsv(teamCount, playersPerTeam, extras = []) {
  const rows = ['player name,division,rank,sibling_group,coach_kid_team,buddy_request,notes'];
  let rank = teamCount * playersPerTeam + extras.length;
  for (let i = 1; i <= teamCount * playersPerTeam; i += 1) {
    rows.push(`Player ${i},U10,${rank--},,,,`);
  }
  extras.forEach((row) => rows.push(row));
  return `${rows.join('\n')}\n`;
}

export async function createReadyRoom({ teamCount, csv, timer = 0, mode = 'standalone_csv' }) {
  const created = await api('/api/draft-v2/rooms', {
    method: 'POST',
    body: {
      name: `${teamCount}-team proof`,
      mode,
      order_type: 'snake',
      pick_timer_seconds: timer,
      teams: Array.from({ length: teamCount }, (_, i) => `Team ${i + 1}`),
    },
  });
  if (created.status !== 200) {
    throw new Error(`create room failed: ${created.text}`);
  }
  const room = created.data;
  if (mode === 'standalone_csv') {
    const imported = await api(`/api/draft-v2/rooms/${room.id}/import-csv`, {
      method: 'POST',
      token: room.commissioner_token,
      body: csv,
      headers: { 'Content-Type': 'text/csv' },
    });
    if (imported.status !== 200) {
      throw new Error(`import csv failed: ${imported.text}`);
    }
  }
  return room;
}

export function connectDraftSocket(roomId, token) {
  const url = `ws://127.0.0.1:8000/api/draft-v2/ws/${roomId}?token=${encodeURIComponent(token)}`;
  const socket = new WebSocket(url);
  const messages = [];
  const waiters = [];
  socket.addEventListener('message', (event) => {
    const payload = JSON.parse(event.data);
    messages.push({ at: Date.now(), payload });
    waiters.splice(0).forEach((resolve) => resolve(payload));
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  return {
    socket,
    messages,
    opened,
    waitFor(predicate, timeoutMs = 5000) {
      const existing = messages.find((item) => predicate(item.payload));
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('websocket timeout')), timeoutMs);
        const check = (payload) => {
          if (predicate(payload)) {
            clearTimeout(timer);
            resolve({ at: Date.now(), payload });
          } else {
            waiters.push(check);
          }
        };
        waiters.push(check);
      });
    },
    close() {
      socket.close();
    },
  };
}
