// One-use, temporary entry point, not included in either production bundle.
// A wrong or missing secret has no access, including to the existence of an office.
import { Buffer } from 'node:buffer';
import { DurableObject } from 'cloudflare:workers';
import { authenticated, json, office, readBody, problem } from './http.mjs';
import { workspaceStore } from './sqlite.mjs';
import { need } from '../frontend/public/core/util.mjs';
import { MAX_IMPORT, snapshot, summary, validate } from './snapshot.mjs';

export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = workspaceStore(ctx.storage);
  }
  readback() {
    const query = (statement) => this.ctx.storage.sql.exec(statement).toArray();
    const unpack = (statement) =>
      query(statement).map((row) => ({ ...row, data: JSON.parse(row.data) }));
    const blobs = query('SELECT DISTINCT id FROM chunks').map(({ id }) => ({
      id,
      base64: this.store.blobGet(id).toString('base64'),
    }));
    return snapshot({
      records: unpack('SELECT type,id,n,data FROM records'),
      counters: query('SELECT k,n FROM counters'),
      logins: query('SELECT user_id,hash,must_change FROM logins'),
      activity: unpack('SELECT seq,project,data FROM activity'),
      blobs,
    });
  }
  requireEmpty() {
    const sql = this.ctx.storage.sql;
    for (const table of [
      'activation',
      'records',
      'counters',
      'activity',
      'logins',
      'sessions',
      'chunks',
    ]) {
      need(
        sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length === 0,
        'Destination not empty.',
        409,
      );
    }
  }
  stage(data, manifest) {
    // All writes and the independent read-back are one synchronous SQLite transaction.
    const sql = this.ctx.storage.sql;
    return this.ctx.storage.transactionSync(() => {
      this.requireEmpty();
      for (const { type, id, n, data: row } of data.records) {
        sql.exec(
          'INSERT INTO records(type,id,n,data) VALUES(?,?,?,?)',
          type,
          id,
          n,
          JSON.stringify(row),
        );
      }
      for (const { k, n } of data.counters) sql.exec('INSERT INTO counters(k,n) VALUES(?,?)', k, n);
      for (const { user_id, hash, must_change } of data.logins)
        this.store.setLogin(user_id, hash, must_change);
      for (const { seq, project, data: row } of data.activity) {
        sql.exec(
          'INSERT INTO activity(seq,project,data) VALUES(?,?,?)',
          seq,
          project,
          JSON.stringify(row),
        );
      }
      for (const { id, base64 } of data.blobs) this.store.blobPut(id, Buffer.from(base64, 'base64'));
      const readback = summary(this.readback());
      need(readback.snapshot === manifest.snapshot, 'The stored records do not match.', 409);
      sql.exec("INSERT INTO activation(id,phase,snapshot) VALUES(1,'staged',?)", manifest.snapshot);
      return { phase: 'staged', ...readback };
    });
  }
  async fetch(request) {
    try {
      return await this.accept(request);
    } catch (error) {
      return problem(error);
    }
  }
  async accept(request) {
    const path = new URL(request.url).pathname;
    const state = this.store.activation();
    if (path === '/transfer/check') {
      if (!state) {
        this.requireEmpty();
        return json({ phase: 'empty', format: 'reude-office-v1' });
      }
      return json({ phase: state.phase, ...summary(this.readback()) });
    }
    if (path === '/transfer/stage') {
      this.requireEmpty();
      const data = JSON.parse((await readBody(request, MAX_IMPORT)).toString('utf8'));
      return json(this.stage(data, await validate(data)));
    }
    if (path === '/transfer/activate') {
      const chosen = (await readBody(request, 80)).toString('utf8');
      return this.ctx.storage.transactionSync(() => {
        const actual = this.store.activation();
        need(
          actual?.phase === 'staged' && actual.snapshot === chosen,
          'Snapshot mismatch or already active.',
          409,
        );
        const checked = summary(this.readback());
        need(checked.snapshot === chosen, 'Recheck failed.', 409);
        this.ctx.storage.sql.exec("UPDATE activation SET phase='active' WHERE id=1");
        return json({ phase: 'active', ...checked });
      });
    }
    return json({ error: 'Not found.' }, 404);
  }
}

// Return only allowlisted aggregate receipts. Never return credentials, files or record content.
const endpoints = new Map([
  ['/transfer/check', 'GET'],
  ['/transfer/stage', 'POST'],
  ['/transfer/activate', 'POST'],
]);
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (
      !authenticated(request, env.REUDE_TRANSFER_SECRET) ||
      url.search ||
      endpoints.get(url.pathname) !== request.method ||
      request.headers.has('origin')
    ) {
      return json({ error: 'Not found.' }, 404);
    }
    try {
      const input = new Request(url, {
        method: request.method,
        body: request.body,
        redirect: 'manual',
      });
      return await office(env).fetch(input);
    } catch (error) {
      return problem(error);
    }
  },
};
