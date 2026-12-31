// Split deployment. The Cloudflare URL accepts calls from the Vercel function only.
import { authenticated, json } from './http.mjs';
import { dispatch } from './workspace.mjs';
export { Workspace } from './workspace.mjs';
export default {
  fetch(request, env) {
    if (!authenticated(request, env.REUDE_GATEWAY_SECRET)) return json({ error: 'Not found.' }, 404);
    return dispatch(request, env, true);
  },
};
