// A narrow same-origin API, not an arbitrary forwarder. Fail closed on missing config.
// Production is pinned by the deployment, never by a request parameter.
export const STAFF_HOST = 'https://workforce.reude.tech';
export const STAFF_ROOM = 'reude-workforce-staff-v2';
const READ = new Set(['state', 'sync', 'log', 'verify', 'export']);
const WRITE = new Set(['login', 'logout', 'password', 'act']);

export function trustedOrigin(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !url.port;
  } catch {
    return false;
  }
}

export function checkRoute(url, method, origin, fetchSite, expected) {
  if (!trustedOrigin(expected)) return 503;
  if (url.origin !== expected || (origin && origin !== expected)) return 403;
  if (method !== 'GET' && (origin !== expected || (fetchSite && fetchSite !== 'same-origin')))
    return 403;
  if (!url.pathname.startsWith('/api/')) return 404;
  const path = url.pathname.slice(5);
  const track = /^track\/[a-zA-Z0-9_-]{21,100}$/.test(path);
  if (method === 'GET' && (READ.has(path) || track || /^file\/F-[a-zA-Z0-9_-]+$/.test(path))) return 0;
  if (method === 'POST' && path === 'setup' && expected === STAFF_HOST) return 0;
  if (method === 'POST' && (WRITE.has(path) || track)) return 0;
  if (method === 'PUT' && path === 'file') return 0;
  return 404;
}

export function staffCookie(raw) {
  return /(?:^|;\s*)(__Host-reude=[\w-]{40,64})(?:;|$)/.exec(raw || '')?.[1] || '';
}

export function officeHeaders(type, cookie, ip) {
  const headers = new Headers();
  if (type) headers.set('content-type', type);
  const session = staffCookie(cookie);
  if (session) headers.set('cookie', session);
  headers.set('x-office-ip', /^[\da-f:.]{1,50}$/i.test(ip || '') ? ip : 'unknown');
  return headers;
}
