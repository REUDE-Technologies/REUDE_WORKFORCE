import { DurableObject } from 'cloudflare:workers';
import { json } from './http.mjs';
import { workspaceStore } from './sqlite.mjs';
import { createApp } from '../server/app.mjs';
export { dispatch } from './http.mjs';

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
