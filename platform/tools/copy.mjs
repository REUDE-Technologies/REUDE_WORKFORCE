import { snapshot, validate, MAX_IMPORT } from '../cloud/snapshot.mjs';
import { inventory, extract } from './source.mjs';

function insist(ok, message) {
  if (!ok) throw new Error(message);
}

// The private operator procedure supplies the verified workers.dev host. Never
// post a snapshot to a URL from a browser request, source database or redirect.
export function destination(origin, secret, send = fetch) {
  const valid = /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/;
  insist(valid.test(origin) && new URL(origin).origin === origin, 'Invalid destination.');
  insist(typeof secret === 'string' && secret.length >= 40, 'Missing migration secret.');
  return async (action, body) => {
    const reply = await send(`${origin}/transfer/${action}`, {
      method: body ? 'POST' : 'GET',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(40000),
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/octet-stream' },
    });
    insist(
      reply.status === 200 && reply.headers.get('content-type')?.includes('application/json'),
      `Target refused ${action} (${reply.status}).`,
    );
    return reply.json();
  };
}

async function checkedSource(read) {
  const size = await inventory(read);
  insist(size.files === size.blobs && size.largest_file <= 4_000_000, 'Review files before migrating.');
  insist(
    size.record_bytes + size.event_bytes + (size.file_bytes * 4) / 3 < MAX_IMPORT,
    'A larger migration is required.',
  );
  const data = snapshot(await extract(read));
  const manifest = await validate(data);
  const body = JSON.stringify(data);
  insist(Buffer.byteLength(body) <= MAX_IMPORT, 'A larger migration is required.');
  return { body, manifest };
}

function match(expected, actual, phase) {
  insist(
    actual.phase === phase && Object.entries(expected).every(([k, v]) => actual[k] === v),
    'The source and destination do not agree. Do not switch users.',
  );
}

export async function move(read, target, step) {
  const state = await target('check');
  if (step === 'stage') {
    insist(state.phase === 'empty' && state.format === 'reude-office-v1', 'Destination is not empty.');
    const { body, manifest } = await checkedSource(read);
    match(manifest, await target('stage', body), 'staged');
    match(manifest, await target('check'), 'staged');
    return manifest;
  }
  if (step === 'activate') {
    insist(state.phase === 'staged', 'Destination must already be staged.');
    const { manifest } = await checkedSource(read);
    match(manifest, state, 'staged');
    match(manifest, await target('activate', manifest.snapshot), 'active');
    match(manifest, await target('check'), 'active');
    // Check the source one last time. It must stay quiescent until handoff.
    const last = await checkedSource(read);
    insist(last.manifest.snapshot === manifest.snapshot, 'Source changed. Keep target unavailable.');
    return manifest;
  }
  if (step === 'verify') {
    const { manifest } = await checkedSource(read);
    match(manifest, state, 'active');
    return manifest;
  }
  throw new Error('Invalid migration step.');
}
