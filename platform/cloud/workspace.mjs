import { DurableObject } from 'cloudflare:workers';
import { json, office } from './http.mjs';
import { workspaceStore } from './sqlite.mjs';
import { createApp } from '../server/app.mjs';
import { checkRoute, officeHeaders } from '../frontend/lib/policy.mjs';

export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = workspaceStore(ctx.storage);
    this.serve = createApp(this.store);
  }
  async fetch(request) {
    // Never treat an unconnected or partially imported service as a new office.
    if (this.store.activation()?.phase !== 'active') {
      return json({ error: 'The workspace is not yet active.' }, 503);
    }
    return this.serve(request);
  }
}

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
    return await office(env).fetch(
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
