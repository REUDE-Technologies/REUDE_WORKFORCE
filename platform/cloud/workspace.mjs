import { DurableObject } from 'cloudflare:workers';
import { json } from './http.mjs';
import { workspaceStore } from './sqlite.mjs';
import { createApp } from '../server/app.mjs';
import { firstAdmin } from '../server/first-admin.mjs';
import { STAFF_HOST, STAFF_ROOM } from '../frontend/lib/policy.mjs';
export { dispatch } from './http.mjs';

export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.fresh = env.STAFF_ORIGIN === STAFF_HOST;
    // Match the actual database ID, never an HTTP header, cookie or URL parameter.
    // A stale Pages release can't open the retired database, even to read it.
    const team = ctx.id.equals(env.OFFICE.idFromName(STAFF_ROOM));
    if (this.fresh !== team || (!team && env.WORKSPACE_MODE !== 'migrated')) return;
    this.store = workspaceStore(ctx.storage);
    this.serve = createApp(this.store);
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (!this.store || (this.fresh && url.origin !== STAFF_HOST)) {
      return json({ error: 'Workspace offline.' }, 403);
    }
    const current = this.store.activation();
    if (this.fresh && !current) {
      return firstAdmin(request, this.store, this.env.FIRST_ADMIN_P256);
    }
    if (url.pathname === '/api/setup') return json({ error: 'Setup is closed.' }, 404);
    // A staged import cannot be opened or reinitialized as a new office.
    if (current?.phase !== 'active' || (this.fresh && current.snapshot !== STAFF_ROOM)) {
      return json({ error: 'The workspace is not yet active.' }, 503);
    }
    return this.serve(request);
  }
}
