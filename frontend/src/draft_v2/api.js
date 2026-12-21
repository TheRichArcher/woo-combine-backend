import api from '../lib/api';

export function isDraftDisabledError(error) {
  return error?.response?.status === 503;
}

export function draftErrorMessage(error, fallback) {
  const detail = error?.response?.data?.detail;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (detail && typeof detail === 'object' && detail.message) return detail.message;
  return error?.message || fallback;
}

export async function getDraftStatus() {
  const response = await api.get('/draft-v2/status');
  return response.data;
}

export async function createDraftRoom(payload) {
  const response = await api.post('/draft-v2/rooms', payload);
  return response.data;
}

export async function getDraftRoom(roomId, token) {
  const response = await api.get(`/draft-v2/rooms/${roomId}`, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
    params: token ? { token } : undefined,
  });
  return response.data;
}

export async function updateDraftRoom(roomId, payload, token) {
  const response = await api.patch(`/draft-v2/rooms/${roomId}`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function importDraftCsv(roomId, payload, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/import-csv`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function importDraftCombine(roomId, payload, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/import-combine`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function joinDraftRoom(payload) {
  const response = await api.post('/draft-v2/join', payload);
  return response.data;
}

export async function startDraftRoom(roomId, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/start`, {}, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function pickDraftPlayer(roomId, payload, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/picks`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function pauseDraftRoom(roomId, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/pause`, {}, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function resumeDraftRoom(roomId, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/resume`, {}, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function undoDraftPick(roomId, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/undo`, {}, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function overrideDraftPick(roomId, payload, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/override`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function completeDraftRoom(roomId, token) {
  const response = await api.post(`/draft-v2/rooms/${roomId}/complete`, {}, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function saveDraftQueue(roomId, payload, token) {
  const response = await api.put(`/draft-v2/rooms/${roomId}/queue`, payload, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
  });
  return response.data;
}

export async function downloadDraftExport(roomId, token) {
  const response = await api.get(`/draft-v2/rooms/${roomId}/export.csv`, {
    headers: token ? { 'X-Draft-Token': token } : undefined,
    responseType: 'blob',
  });
  return response.data;
}

export function resolveApiBase() {
  const viteBase = import.meta.env?.VITE_API_BASE;
  if (viteBase) return viteBase;
  if (typeof process !== 'undefined' && process.env?.VITE_API_BASE) {
    return process.env.VITE_API_BASE;
  }
  if (typeof window !== 'undefined' && window.location) {
    return `${window.location.origin}/api`;
  }
  return 'http://localhost:3000/api';
}

export function buildDraftSocketUrl(roomId, token) {
  const base = resolveApiBase().replace(/\/$/, '');
  const wsBase = base.replace(/^http/i, 'ws');
  const params = new URLSearchParams();
  if (token) params.set('token', token);
  const query = params.toString();
  return `${wsBase}/draft-v2/ws/${encodeURIComponent(roomId)}${query ? `?${query}` : ''}`;
}

export function buildCombineSnapshot(players = []) {
  return players.map((player, index) => ({
    id: player.id || player.player_id || `player-${index + 1}`,
    name: player.name || `${player.first_name || ''} ${player.last_name || ''}`.trim(),
    division: player.division || player.age_group || player.ageGroup || '',
    rank: player.rank ?? player.overall_rank ?? index + 1,
    score: player.score ?? player.compositeScore ?? player.composite_score ?? null,
    sibling_group: player.sibling_group || player.siblingGroup || '',
    coach_kid_team: player.coach_kid_team || player.coachKidTeam || '',
    buddy_request: player.buddy_request || player.buddy_request_raw || player.buddyRequest || '',
    notes: player.notes || '',
  }));
}
