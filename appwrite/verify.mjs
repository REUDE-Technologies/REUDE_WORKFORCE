// appwrite/verify.mjs - read-only check that Appwrite is ready for REUDE Workforce. Changes nothing.
//   APPWRITE_ENDPOINT=... APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... [APPWRITE_TEAM_ID=workforce] [SITE_ORIGIN=https://...] node appwrite/verify.mjs
// Part 1 uses the server key and lists what is in Appwrite. Part 2 asks like an anonymous browser would: without a
// session nothing may be readable. Exit code 1 means the site is not ready.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY;
const DB = process.env.APPWRITE_DATABASE_ID || 'reude_db', BUCKET = process.env.APPWRITE_BUCKET_ID || 'team_files', TEAM = process.env.APPWRITE_TEAM_ID || 'workforce';
const SITE = process.env.SITE_ORIGIN || '';
if (!PROJECT || !KEY) { console.error('Set APPWRITE_PROJECT_ID and APPWRITE_API_KEY first.'); process.exit(1); }
const get = async (path, headers) => {
  const res = await fetch(ENDPOINT + path, { headers: { 'X-Appwrite-Project': PROJECT, ...headers } });
  return { ok: res.ok, status: res.status, acao: res.headers.get('access-control-allow-origin'), data: await res.json().catch(() => ({})) };
};
const asKey = (path) => get(path, { 'X-Appwrite-Key': KEY });
const asSite = (path) => get(path, SITE ? { Origin: SITE } : {});
const limit100 = '?' + new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'limit', values: [100] }) });
const blocked = (r) => r.status === 401 && /missing scope/i.test(JSON.stringify(r.data));
let bad = 0; const no = (m) => { bad++; console.error('  PROBLEM  ' + m); };
const teamOnly = (perms, what) => {
  const open = perms.filter((p) => /"(any|users|guests)"/.test(p));
  if (open.length) no(`${what} is open to ${open.join(', ')}: run appwrite/setup.mjs again so only team:${TEAM} has access`);
  if (!perms.some((p) => p === `read("team:${TEAM}")`)) no(`${what} cannot be read by team ${TEAM}`);
};

console.log('1. What is in Appwrite (project ' + PROJECT + ')');
const d = await asKey(`/databases/${DB}`); console.log('  database ' + DB + ': ' + (d.ok ? 'found, named "' + d.data.name + '"' : 'NOT FOUND (' + d.status + ')')); if (!d.ok) no('database ' + DB + ' is missing');
for (const col of ['orders', 'claims', 'users', 'notification_reads']) {
  const c = await asKey(`/databases/${DB}/collections/${col}`);
  const docs = await asKey(`/databases/${DB}/collections/${col}/documents${limit100}`);
  if (!c.ok && !blocked(c) || !docs.ok) { console.log('  collection ' + col + ': NOT FOUND (' + docs.status + ')'); no('collection ' + col + ' is missing'); continue; }
  console.log('  collection ' + col + ': ' + (c.ok ? (c.data.attributes || []).length + ' columns, ' : '') + (docs.data.total ?? '?') + ' documents');
  if (c.ok) teamOnly(c.data.$permissions || [], 'collection ' + col);
}
const b = await asKey(`/storage/buckets/${BUCKET}`);
console.log('  bucket ' + BUCKET + ': ' + (b.ok ? 'found, named "' + b.data.name + '"' : blocked(b) ? 'not checked (key cannot read buckets)' : 'NOT FOUND (' + b.status + ')'));
if (b.ok) teamOnly(b.data.$permissions || [], 'bucket ' + BUCKET);
const t = await asKey(`/teams/${TEAM}`);
console.log('  team ' + TEAM + ': ' + (t.ok ? 'found, ' + t.data.total + ' member(s)' : 'NOT FOUND (' + t.status + ')'));
if (!t.ok) no('team ' + TEAM + ' is missing (run appwrite/setup.mjs)'); else if (!t.data.total) no('the team has no members yet (node appwrite/add-member.mjs <email> "<name>" <password>)');

console.log('2. Asking like an anonymous browser does (no key' + (SITE ? ', Origin ' + SITE : '') + ')');
const o = await asSite(`/databases/${DB}/collections/orders/documents${limit100}`);
if (o.ok) no('orders are readable WITHOUT signing in (' + o.data.total + ' documents). Run appwrite/setup.mjs again.');
else console.log('  orders: not readable without a session (' + o.status + ') - correct');
const f = await asSite(`/storage/buckets/${BUCKET}/files`);
if (f.ok) no('team files are readable WITHOUT signing in. Run appwrite/setup.mjs again.');
else console.log('  team files: not readable without a session (' + f.status + ') - correct');
if (SITE) {
  const probe = await get('/account', { Origin: SITE });
  if (probe.acao && probe.acao !== SITE && probe.acao !== '*') no('Appwrite did not allow ' + SITE + ' (Access-Control-Allow-Origin: ' + probe.acao + '). Add the Web platform hostname ' + new URL(SITE).hostname);
  else console.log('  CORS: ' + (probe.acao ? 'the site address is allowed' : 'not reported by this endpoint; add the Web platform if sign-in fails in the browser'));
}
console.log(bad ? '\nNOT READY: ' + bad + ' problem(s) above.' : '\nREADY: team-only access is in place.');
process.exit(bad ? 1 : 0);
