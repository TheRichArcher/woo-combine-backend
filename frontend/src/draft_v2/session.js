const STORAGE_PREFIX = 'woo-draft-v2:';

export function sessionKey(roomId) {
  return `${STORAGE_PREFIX}${roomId}`;
}

export function saveDraftSession(roomId, session) {
  if (!roomId) return;
  sessionStorage.setItem(sessionKey(roomId), JSON.stringify(session || {}));
}

export function readDraftSession(roomId) {
  if (!roomId) return null;
  try {
    const raw = sessionStorage.getItem(sessionKey(roomId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearDraftSession(roomId) {
  if (!roomId) return;
  sessionStorage.removeItem(sessionKey(roomId));
}
