// appwrite/add-member.mjs - gives one person access to REUDE Workforce: creates (or finds) the Appwrite user,
// marks the e-mail as verified and adds them to the Workforce team. Then add the same e-mail to the person in
// Admin > Users & roles inside the app, so their workspace role (Admin, Procurement, Engineer, QC, Management) applies.
//
//   APPWRITE_ENDPOINT=... APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... node appwrite/add-member.mjs <email> "<name>" [password]
//
// Without a password the person must use "Forgot password" in Appwrite or be given one by the administrator later.
const ENDPOINT = (process.env.APPWRITE_ENDPOINT || 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
const PROJECT = process.env.APPWRITE_PROJECT_ID, KEY = process.env.APPWRITE_API_KEY, TEAM = process.env.APPWRITE_TEAM_ID || 'workforce';

export async function ensureMember({ api, team, email, password, name, roles = ['member'] }) {
  const query = new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'equal', attribute: 'email', values: [email] }) });
  const found = await api('GET', `/users?${query}`);
  let user = found.ok ? (found.data.users || []).find((u) => String(u.email).toLowerCase() === email) : null;
  if (!user) {
    if (!password || password.length < 8) throw new Error(`No Appwrite user for ${email} yet: give a password of at least 8 characters to create one.`);
    const created = await api('POST', '/users', { userId: 'unique()', email, password, name });
    if (!created.ok) throw new Error('Could not create the user: ' + (created.data.message || created.status));
    user = created.data;
    console.log('  created  user ' + email);
  } else console.log('  exists   user ' + email + ' (reused)');
  if (!user.emailVerification) {
    const verified = await api('PATCH', `/users/${user.$id}/verification`, { emailVerification: true });
    if (!verified.ok) throw new Error('Could not mark the e-mail as verified: ' + (verified.data.message || verified.status));
  }
  const members = await api('GET', `/teams/${team}/memberships?` + new URLSearchParams({ 'queries[0]': JSON.stringify({ method: 'equal', attribute: 'userId', values: [user.$id] }) }));
  const member = members.ok && (members.data.memberships || []).find((m) => m.userId === user.$id);
  if (!member) {
    const added = await api('POST', `/teams/${team}/memberships`, { userId: user.$id, roles, name });
    if (!added.ok) throw new Error('Could not add the team membership: ' + (added.data.message || added.status));
    console.log('  added    ' + email + ' to team ' + team);
  } else console.log('  exists   ' + email + ' is already in team ' + team);
  return user;
}

if (process.argv[1] && /add-member\.mjs$/.test(process.argv[1])) {
  const [email, name, password] = process.argv.slice(2);
  if (!PROJECT || !KEY || !email || !name) {
    console.error('Usage: APPWRITE_PROJECT_ID=... APPWRITE_API_KEY=... node appwrite/add-member.mjs <email> "<name>" [password]');
    process.exit(1);
  }
  const api = async (method, path, body) => {
    const res = await fetch(ENDPOINT + path, { method, headers: { 'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  };
  try {
    const user = await ensureMember({ api, team: TEAM, email: email.trim().toLowerCase(), password, name });
    console.log(`Done. User ID ${user.$id}. Now open Admin > Users & roles in the app and put ${email} on the matching person.`);
  } catch (e) { console.error('FAILED ' + e.message); process.exit(1); }
}
