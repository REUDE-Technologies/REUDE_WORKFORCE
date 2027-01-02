import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import { checkRoute, officeHeaders, STAFF_HOST, STAFF_ROOM } from '../frontend/lib/policy.mjs';
import { Refused } from '../frontend/public/core/util.mjs';

export function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      ...headers,
    },
  });
}

export function authenticated(request, secret) {
  if (typeof secret !== 'string' || secret.length < 40) return false;
  const received = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function readBody(request, limit) {
  const large = () => new Refused('Request is too large.', 413);
  if (Number(request.headers.get('content-length')) > limit) throw large();
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw large();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

export function problem(error) {
  if (error instanceof Refused) return json({ error: error.message }, error.status);
  return json(
    { error: 'Request did not complete. Refresh and check the record before retrying.' },
    500,
  );
}

// The historical migration receiver is tied to the original database, not the new office.
export function office(env) {
  return env.OFFICE.getByName('reude-office-v1', { locationHint: 'apac' });
}

// All staff addresses use the same origin check and the same office identifier.
export async function dispatch(request, env, fromGateway) {
  const url = new URL(request.url);
  const staffOrigin = env.STAFF_ORIGIN;
  const origin = request.headers.get('origin');
  if (fromGateway && origin !== staffOrigin) return json({ error: 'Not found.' }, 404);
  const siteURL = fromGateway && staffOrigin ? new URL(url.pathname + url.search, staffOrigin) : url;
  const rejected = checkRoute(
    siteURL,
    request.method,
    origin,
    request.headers.get('sec-fetch-site'),
    staffOrigin,
  );
  if (rejected) return json({ error: 'Request not available.' }, rejected);
  const ip = request.headers.get(fromGateway ? 'x-office-ip' : 'cf-connecting-ip');
  const headers = officeHeaders(request.headers.get('content-type'), request.headers.get('cookie'), ip);
  try {
    const target = staffOrigin === STAFF_HOST
      ? env.OFFICE.getByName(STAFF_ROOM, { locationHint: 'apac' })
      : office(env);
    return await target.fetch(
      new Request(request.url, {
        method: request.method,
        headers,
        body: request.body,
        redirect: 'manual',
      }),
    );
  } catch {
    return json({ error: 'Workspace unavailable. Refresh before retrying.' }, 503);
  }
}
