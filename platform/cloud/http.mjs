import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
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

// One stable object ID is shared by the one-time receiver and the permanent API.
export function office(env) {
  return env.OFFICE.getByName('reude-office-v1', { locationHint: 'apac' });
}
