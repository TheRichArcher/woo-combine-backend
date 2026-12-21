import api from '../lib/api';
import { buildCombineSnapshot } from './api';

export const BUNDLE_ACCESS_KEY = 'woo-bundle-access';
export const BUNDLE_ACCESS_EVENT = 'woo-bundle-access-changed';
export const COMBINE_SNAPSHOT_KEY = 'woo-combine-draft-snapshot';
export const LINKED_ROOMS_KEY = 'woo-draft-linked-rooms';

export function hasBundleAccess() {
  try {
    return localStorage.getItem(BUNDLE_ACCESS_KEY) === '1';
  } catch {
    return false;
  }
}

export function setBundleAccess() {
  try {
    localStorage.setItem(BUNDLE_ACCESS_KEY, '1');
  } catch {
    // Ignore storage failures; the in-memory UI can still continue.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(BUNDLE_ACCESS_EVENT));
  }
}

export function saveCombineSnapshot(snapshot) {
  try {
    sessionStorage.setItem(COMBINE_SNAPSHOT_KEY, JSON.stringify(snapshot || null));
  } catch {
    // Ignore storage failures.
  }
}

export function readCombineSnapshot() {
  try {
    const raw = sessionStorage.getItem(COMBINE_SNAPSHOT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearCombineSnapshot() {
  try {
    sessionStorage.removeItem(COMBINE_SNAPSHOT_KEY);
  } catch {
    // Ignore storage failures.
  }
}

function readLinkedRoomMap() {
  try {
    const raw = localStorage.getItem(LINKED_ROOMS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLinkedRoom(eventId, roomId) {
  if (!eventId || !roomId) return;
  const next = { ...readLinkedRoomMap(), [eventId]: roomId };
  try {
    localStorage.setItem(LINKED_ROOMS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures.
  }
}

export function readLinkedRoom(eventId) {
  if (!eventId) return '';
  return readLinkedRoomMap()[eventId] || '';
}

export async function loadCombinePlayers(eventId, providedPlayers) {
  if (providedPlayers && providedPlayers.length > 0) {
    return buildCombineSnapshot(providedPlayers);
  }
  if (!eventId) return [];

  try {
    const rankings = await api.get(`/rankings?event_id=${encodeURIComponent(eventId)}`);
    const ranked = rankings.data?.rankings || rankings.data || [];
    if (Array.isArray(ranked) && ranked.length > 0) {
      return buildCombineSnapshot(ranked);
    }
  } catch {
    // Fall through to the player list.
  }

  const players = await api.get(`/players?event_id=${encodeURIComponent(eventId)}&page=1&limit=500`);
  const list = Array.isArray(players.data) ? players.data : players.data?.players || [];
  return buildCombineSnapshot(list);
}

export async function prepareCombineHandoff({ eventId, leagueId, eventName, players } = {}) {
  setBundleAccess();
  const snapshotPlayers = await loadCombinePlayers(eventId, players);
  saveCombineSnapshot({
    event_id: eventId || null,
    league_id: leagueId || null,
    event_name: eventName || '',
    players: snapshotPlayers,
  });
  return snapshotPlayers;
}

export function wooDraftEntryPath(eventId) {
  const linked = readLinkedRoom(eventId);
  if (linked) return `/woo-draft/rooms/${linked}`;
  return '/woo-draft/new?source=combine';
}
