import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { createGateway } from '../frontend/api/index.mjs';
import { destination } from '../tools/copy.mjs';

const key = () => randomBytes(32).toString('hex');
export const staff = 'https://office.example.invalid';
const api = 'https://office-api.example.workers.dev';

export async function sandbox() {
  const directory = await mkdtemp(resolve('.reude-test-'));
  const bridge = key(),
    transfer = key();
  let mf;
  async function use(name) {
    if (mf) await mf.dispose();
    const { outputFiles } = await build({
      entryPoints: [`cloud/${name}.mjs`],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      external: ['node:*', 'cloudflare:workers'],
      write: false,
      target: 'es2022',
    });
    const env = { STAFF_ORIGIN: staff, WORKSPACE_MODE: 'migrated' };
    if (name === 'receive') env.REUDE_TRANSFER_SECRET = transfer;
    if (name === 'worker') env.REUDE_GATEWAY_SECRET = bridge;
    mf = new Miniflare(
      convertV4MiniflareOptions({
        name: 'office',
        modules: true,
        script: outputFiles[0].text,
        cf: false,
        host: '127.0.0.1',
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat'],
        durableObjects: { OFFICE: { className: 'Workspace', useSQLite: true } },
        resourcePersistencePath: directory,
        bindings: env,
      }),
    );
    await mf.ready;
  }
  const send = (url, options) => mf.dispatchFetch(String(url), options);
  const target = destination(api, transfer, send);
  const gateway = createGateway(
    { STAFF_ORIGIN: staff, OFFICE_API_ORIGIN: api, REUDE_GATEWAY_SECRET: bridge },
    send,
  );
  async function relay(path, init) {
    const req = Readable.from(init.body ? [Buffer.from(init.body)] : []);
    req.headers = { host: new URL(staff).host, ...init.headers };
    req.method = init.method;
    req.url = path;
    let status, body;
    const headers = new Headers();
    const res = {
      setHeader: (k, v) => headers.set(k, v),
      writeHead(s, extra = {}) {
        status = s;
        for (const [k, v] of Object.entries(extra)) headers.set(k, v);
      },
      end(value) {
        body = value;
      },
    };
    await gateway(req, res);
    return new Response(body, { status, headers });
  }
  function client(split = false) {
    let cookie = '';
    async function request(method, path, payload, overrides = {}) {
      const raw = Buffer.isBuffer(payload);
      const headers = {
        ...(method !== 'GET' ? { origin: staff, 'sec-fetch-site': 'same-origin' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(payload && !raw ? { 'content-type': 'application/json' } : {}),
        ...overrides,
      };
      const opts = {
        method,
        headers,
        body: raw ? payload : payload ? JSON.stringify(payload) : undefined,
      };
      const response = split ? await relay(path, opts) : await send(staff + path, opts);
      const next = response.headers.get('set-cookie');
      if (next) cookie = next.split(';')[0];
      const data = response.headers.get('content-type')?.includes('application/json')
        ? await response.json()
        : Buffer.from(await response.arrayBuffer());
      return { status: response.status, data, headers: response.headers };
    }
    request.act = (action, args) => request('POST', '/api/act', { action, args });
    request.login = (email, password) => request('POST', '/api/login', { email, password });
    request.sync = () => request('GET', '/api/sync');
    return request;
  }
  return {
    use,
    client,
    target,
    send,
    relay,
    api,
    async close() {
      if (mf) await mf.dispose();
      await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    },
  };
}
