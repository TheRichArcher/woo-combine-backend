export function isWooDraftPath(pathname = '') {
  const path = String(pathname || '');
  return (
    path === '/woo-draft' ||
    path.startsWith('/woo-draft/') ||
    path === '/draft-v2' ||
    path.startsWith('/draft-v2/')
  );
}

export function currentPathname() {
  if (typeof window === 'undefined' || !window.location) return '';
  return window.location.pathname || '';
}

export function draftAppBase(pathname = currentPathname()) {
  return String(pathname || '').startsWith('/woo-draft') ? '/woo-draft' : '/draft-v2';
}

export function draftHomePath(pathname = currentPathname()) {
  return String(pathname || '').startsWith('/woo-draft') ? '/woo-draft' : '/woo-draft';
}

export function draftNewPath(search = '', pathname = currentPathname()) {
  const base = `${draftAppBase(pathname)}/new`;
  if (!search) return base;
  return search.startsWith('?') ? `${base}${search}` : `${base}?${search}`;
}

export function draftJoinPath(code = '', pathname = currentPathname()) {
  const base = `${draftAppBase(pathname)}/join`;
  return code ? `${base}/${code}` : base;
}

export function draftRoomPath(roomId, pathname = currentPathname()) {
  return `${draftAppBase(pathname)}/rooms/${roomId}`;
}
