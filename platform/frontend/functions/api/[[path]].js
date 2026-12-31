// Only the approved production host gets the office binding. No transfer routes.
import { dispatch } from '../../../cloud/http.mjs';

export function onRequest({ request, env }) {
  return dispatch(request, env, false);
}
