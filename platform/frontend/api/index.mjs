import { trustedOrigin, checkRoute, officeHeaders } from '../lib/policy.mjs';

export const config = { api: { bodyParser: false } };

async function body(req) {
  if (req.method === 'GET') return undefined;
  const max = req.method === 'PUT' ? 4_000_000 : 2_000_000;
  if (Number(req.headers['content-length']) > max) throw new RangeError();
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > max) throw new RangeError();
    return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > max) throw new RangeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function createGateway(env, send = fetch) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    function fail(status) {
      const message = {
        403: 'Please use the staff site.',
        404: 'Not found.',
        413: 'File too large.',
        502: 'Could not confirm the result. Refresh before retrying.',
        503: 'Workspace unavailable.',
      }[status];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    }
    const { STAFF_ORIGIN, OFFICE_API_ORIGIN, REUDE_GATEWAY_SECRET } = env;
    if (
      !trustedOrigin(OFFICE_API_ORIGIN) ||
      !new URL(OFFICE_API_ORIGIN).hostname.endsWith('.workers.dev') ||
      !trustedOrigin(STAFF_ORIGIN) ||
      !REUDE_GATEWAY_SECRET ||
      REUDE_GATEWAY_SECRET.length < 40
    )
      return fail(503);
    try {
      if (req.headers.host !== new URL(STAFF_ORIGIN).host || !req.url?.startsWith('/api/'))
        return fail(403);
      const url = new URL(req.url, STAFF_ORIGIN);
      const rejected = checkRoute(
        url,
        req.method,
        req.headers.origin,
        req.headers['sec-fetch-site'],
        STAFF_ORIGIN,
      );
      if (rejected) return fail(rejected);
      const dest = new URL(OFFICE_API_ORIGIN);
      dest.pathname = url.pathname;
      dest.search = url.search;
      const ip = (
        req.headers['x-vercel-forwarded-for'] ||
        req.headers['x-real-ip'] ||
        req.socket?.remoteAddress ||
        ''
      )
        .split(',')[0]
        .trim();
      const headers = officeHeaders(req.headers['content-type'], req.headers.cookie, ip);
      headers.set('authorization', `Bearer ${REUDE_GATEWAY_SECRET}`);
      headers.set('origin', STAFF_ORIGIN);
      const payload = await body(req);
      const upstream = await send(dest, {
        method: req.method,
        headers,
        body: payload,
        redirect: 'error',
        signal: AbortSignal.timeout(24500),
      });
      const content = Buffer.from(await upstream.arrayBuffer());
      if (content.length > 4_400_000) return fail(502);
      for (const key of ['content-type', 'content-disposition', 'content-security-policy']) {
        const value = upstream.headers.get(key);
        if (value) res.setHeader(key, value);
      }
      const cookie = upstream.headers.get('set-cookie');
      if (cookie?.startsWith('__Host-reude=')) res.setHeader('set-cookie', cookie);
      res.writeHead(upstream.status);
      res.end(content);
    } catch (error) {
      if (!res.headersSent) return fail(error instanceof RangeError ? 413 : 502);
      if (!res.writableEnded) res.end();
    }
  };
}

export default createGateway(process.env);
