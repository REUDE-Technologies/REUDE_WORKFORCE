// Single-host alternative. Same data and UI with no Vercel function or shared token.
import { STAFF_HOST } from '../frontend/lib/policy.mjs';
import { dispatch } from './workspace.mjs';
export { Workspace } from './workspace.mjs';
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (env.STAFF_ORIGIN === STAFF_HOST && url.origin !== STAFF_HOST) {
      if (request.method === 'GET' && url.pathname === '/') {
        return Response.redirect(STAFF_HOST + '/', 302);
      }
      return new Response('Not available.', { status: 403 });
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    return dispatch(request, env, false);
  },
};
