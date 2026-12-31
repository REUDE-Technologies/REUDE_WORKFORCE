// Single-host alternative. Same data and UI with no Vercel function or shared token.
import { dispatch } from './workspace.mjs';
export { Workspace } from './workspace.mjs';
export default {
  fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    return dispatch(request, env, false);
  },
};
