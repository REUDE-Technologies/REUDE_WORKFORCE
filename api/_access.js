// Staff API access uses the same Appwrite team as the browser's database and storage calls.
// No Appwrite API key, staff password or persisted session token is used by these functions.
'use strict';
const L = require('./_lib.js');

function originFor(env) {
  const hostname = env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  const address = env.SITE_ORIGIN || (hostname && `https://${hostname}`);
  if (!address) return '';
  try {
    const url = new URL(address);
    if (url.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(url.hostname)) return url.origin;
  } catch { /* Show a setup error for invalid configuration. */ }
  return '';
}

function settings(env = process.env) {
  // A hosted prototype is a separate browser-only app, never an anonymous server workspace.
  if (env.WORKFORCE_PROTOTYPE === 'browser') {
    return { prototype: true, configured: false, staffRequired: false };
  }
  const value = (name, fallback = '') => String(env['VITE_' + name] || env[name] || fallback).trim();
  const endpoint = value('APPWRITE_ENDPOINT', 'https://cloud.appwrite.io/v1').replace(/\/+$/, '');
  const projectId = value('APPWRITE_PROJECT_ID');
  const databaseId = value('APPWRITE_DATABASE_ID', 'reude_db');
  const bucketId = value('APPWRITE_BUCKET_ID', 'team_files');
  const configured = Boolean(projectId && !/paste|your project/i.test(projectId));
  const siteOrigin = originFor(env);
  // A local, isolated demo must opt in explicitly. Missing production settings never enable demo access.
  const demo = env.WORKFORCE_LOCAL_DEMO === '1' && !['production', 'preview'].includes(env.VERCEL_ENV || '') && env.NODE_ENV !== 'production' && !configured;
  const staffRequired = !demo;
  let setupError;
  if (staffRequired) {
    if (!configured || !env.APPWRITE_TEAM_ID || !env.APPWRITE_ADMIN_USER_ID || !/^https:\/\//.test(endpoint)) {
      setupError = 'Set the Appwrite HTTPS endpoint, project, team and administrator user ID on the server.';
    } else if (!env.BLOB_READ_WRITE_TOKEN) {
      setupError = 'Connect a private Vercel Blob store to this deployment.';
    } else if (!siteOrigin) {
      setupError = 'Set SITE_ORIGIN to the HTTPS address of this deployment.';
    }
  }
  return { endpoint, projectId, databaseId, bucketId, configured, siteOrigin, staffRequired, setupError };
}

async function staff(req) {
  const config = settings();
  if (config.prototype) throw new L.HttpError(403, 'Staff services are disabled in this prototype.');
  if (config.setupError) throw new L.HttpError(503, config.setupError);
  if (!config.staffRequired) return null;
  const auth = /^Bearer (\S+)$/i.exec(req.headers.authorization || '');
  if (!auth) throw new L.HttpError(401, 'Please sign in to REUDE Workforce.');

  const read = async (path) => {
    let response;
    try {
      response = await fetch(config.endpoint + path, {
        headers: { 'X-Appwrite-Project': config.projectId, 'X-Appwrite-JWT': auth[1] },
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000),
      });
    } catch {
      throw new L.HttpError(503, 'Cannot reach Appwrite to verify your team. Please retry.');
    }
    if (path === '/account' && response.status === 401) throw new L.HttpError(401, 'Please sign in again.');
    if ([401, 403, 404].includes(response.status)) throw new L.HttpError(403, 'Ask an administrator to add you to the Workforce team.');
    if (!response.ok) throw new L.HttpError(503, 'Team verification is temporarily unavailable.');
    return response.json();
  };

  const teamId = process.env.APPWRITE_TEAM_ID;
  const [account, team] = await Promise.all([read('/account'), read('/teams/' + encodeURIComponent(teamId))]);
  if (!account.$id || !account.status || team.$id !== teamId) throw new L.HttpError(403, 'Active team membership is required.');
  return account;
}

function actorFor(account, state) {
  if (!account) return null;
  const bootstrap = account.$id === process.env.APPWRITE_ADMIN_USER_ID;
  if (bootstrap && !state) return { id: 'u-admin', name: 'Admin', role: 'Admin' };
  if (!state) throw new L.HttpError(403, 'Have the administrator open the workspace once first.');
  const email = String(account.email || '').trim().toLowerCase();
  const people = state.users.filter((user) => bootstrap ? user.id === 'u-admin' : (
    user.id !== 'u-admin' && account.emailVerification && email && String(user.email || '').trim().toLowerCase() === email
  ));
  if (people.length !== 1) throw new L.HttpError(403, 'Verify your email and ask the administrator to link it to one workspace user.');
  const { id, name, role } = people[0];
  return { id, name, role };
}

// Convenience for endpoints that do not already read the workspace themselves.
async function actor(req, roles) {
  const account = await staff(req);
  if (!account) return null;
  const user = actorFor(account, (await L.readState()).state);
  if (roles && !roles.includes(user.role)) throw new L.HttpError(403, 'Your workspace role cannot do that.');
  return user;
}

module.exports = { settings, originFor, staff, actorFor, actor };
