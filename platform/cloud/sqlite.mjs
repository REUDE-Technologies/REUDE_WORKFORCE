// Private storage for a single company. Only its Durable Object has access.
import { Buffer } from 'node:buffer';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS records(
    type TEXT NOT NULL, id TEXT NOT NULL, n INTEGER NOT NULL,
    data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(type,id)
  );
  CREATE INDEX IF NOT EXISTS record_order ON records(type,n);
  CREATE TABLE IF NOT EXISTS counters(k TEXT PRIMARY KEY,n INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS activity(
    seq INTEGER PRIMARY KEY, project TEXT, data TEXT NOT NULL CHECK(json_valid(data))
  );
  CREATE INDEX IF NOT EXISTS activity_project ON activity(project,seq);
  CREATE TRIGGER IF NOT EXISTS activity_no_edit BEFORE UPDATE ON activity
    BEGIN SELECT RAISE(ABORT,'The activity log cannot be changed'); END;
  CREATE TRIGGER IF NOT EXISTS activity_no_delete BEFORE DELETE ON activity
    BEGIN SELECT RAISE(ABORT,'The activity log cannot be deleted'); END;
  CREATE TABLE IF NOT EXISTS logins(
    user_id TEXT PRIMARY KEY, hash TEXT NOT NULL,
    must_change INTEGER NOT NULL DEFAULT 1 CHECK(must_change IN(0,1))
  );
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS session_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
  CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY,expires INTEGER NOT NULL,hits INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS rate_expiry ON rate_limits(expires);
  CREATE TABLE IF NOT EXISTS chunks(id TEXT NOT NULL,part INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(id,part));
  CREATE TABLE IF NOT EXISTS activation(
    id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, snapshot TEXT NOT NULL
  );
`;

export const MAX_FILE = 4_000_000;
const PART_SIZE = 512 * 1024;

export function workspaceStore(storage) {
  const sql = storage.sql;
  sql.exec(SCHEMA);
  const first = (query, ...args) => sql.exec(query, ...args).toArray()[0];
  const objects = (query, ...args) =>
    sql
      .exec(query, ...args)
      .toArray()
      .map((row) => JSON.parse(row.data));
  const bump = (key) =>
    sql
      .exec(
        `
    INSERT INTO counters(k,n) VALUES(?,1)
    ON CONFLICT(k) DO UPDATE SET n=n+1 RETURNING n`,
        key,
      )
      .one().n;
  const setLogin = (id, hash, must) => {
    sql.exec(
      `INSERT INTO logins(user_id,hash,must_change) VALUES(?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET hash=excluded.hash,must_change=excluded.must_change`,
      id,
      hash,
      must ? 1 : 0,
    );
  };
  const dropSessions = (id, keep = '') => {
    sql.exec('DELETE FROM sessions WHERE user_id=? AND token<>?', id, keep);
  };
  function blobPut(id, bytes) {
    if (!bytes.length || bytes.length > MAX_FILE) throw new Error('Invalid upload size');
    for (let offset = 0; offset < bytes.length; offset += PART_SIZE) {
      const chunk = bytes.subarray(offset, offset + PART_SIZE);
      sql.exec('INSERT INTO chunks(id,part,data) VALUES(?,?,?)', id, offset / PART_SIZE, chunk);
    }
  }
  function blobGet(id) {
    const chunks = sql.exec('SELECT data FROM chunks WHERE id=? ORDER BY part', id).toArray();
    return chunks.length ? Buffer.concat(chunks.map((row) => Buffer.from(row.data))) : undefined;
  }
  // A missing activation marker alone must never authorize registration over real data.
  // Only request counters may exist before a new office is created.
  const pristine = () => !first(`SELECT 1 WHERE
    EXISTS(SELECT 1 FROM activation) OR EXISTS(SELECT 1 FROM records) OR
    EXISTS(SELECT 1 FROM logins) OR EXISTS(SELECT 1 FROM sessions) OR
    EXISTS(SELECT 1 FROM activity) OR EXISTS(SELECT 1 FROM counters) OR
    EXISTS(SELECT 1 FROM chunks)`);
  const transaction = {
    pristine,
    activateFresh(marker) {
      sql.exec("INSERT INTO activation(id,phase,snapshot) VALUES(1,'active',?)", marker);
    },
    setLogin,
    dropSessions,
    blobPut,
    login: (id) => first('SELECT * FROM logins WHERE user_id=?', id),
    addSession(token, id, expires) {
      sql.exec('DELETE FROM sessions WHERE expires<=?', Date.now());
      sql.exec('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', token, id, expires);
    },
    all(type) {
      return objects('SELECT data FROM records WHERE type=? ORDER BY n', type);
    },
    readMany(types) {
      const rows = Object.fromEntries(types.map((type) => [type, []]));
      if (types.length) {
        const placeholders = types.map(() => '?').join(',');
        const matches = sql.exec(
          `SELECT type,data FROM records WHERE type IN (${placeholders}) ORDER BY n`,
          ...types,
        );
        for (const row of matches) rows[row.type].push(JSON.parse(row.data));
      }
      return rows;
    },
    put(type, record) {
      const n = bump('_seq');
      sql.exec(
        `INSERT INTO records(type,id,n,data) VALUES(?,?,?,?)
        ON CONFLICT(type,id) DO UPDATE SET data=excluded.data`,
        type,
        record.id,
        n,
        JSON.stringify(record),
      );
    },
    next: bump,
    log(entry) {
      sql.exec(
        'INSERT INTO activity(seq,project,data) VALUES(?,?,?)',
        entry.seq,
        entry.projectId ?? null,
        JSON.stringify(entry),
      );
    },
    lastLog() {
      return objects('SELECT data FROM activity ORDER BY seq DESC LIMIT 1')[0];
    },
    logs({ projectId, limit }) {
      const count = Math.max(0, Math.floor(limit));
      return projectId
        ? objects(
            'SELECT data FROM activity WHERE project=? ORDER BY seq DESC LIMIT ?',
            projectId,
            count,
          )
        : objects('SELECT data FROM activity ORDER BY seq DESC LIMIT ?', count);
    },
  };
  // The engine awaits its rules and audit digest. Use the asynchronous storage
  // transaction, not an async callback inside transactionSync. No network I/O here.
  const run = (fn) => storage.transaction(async () => fn(transaction));
  return {
    kind: 'Cloudflare SQLite',
    read: run,
    tx: run,
    blobGet,
    blobPut,
    dropSessions,
    setLogin,
    seq: () => first("SELECT n FROM counters WHERE k='_seq'")?.n ?? 0,
    activation: () => first('SELECT phase,snapshot FROM activation WHERE id=1'),
    login: (id) => first('SELECT * FROM logins WHERE user_id=?', id),
    getPrincipal(token) {
      const row = first(
        `SELECT r.data,l.must_change FROM sessions s
        JOIN records r ON r.type='user' AND r.id=s.user_id
        JOIN logins l ON l.user_id=s.user_id WHERE s.token=? AND s.expires>?`,
        token,
        Date.now(),
      );
      return row && { ...JSON.parse(row.data), mustChange: !!row.must_change };
    },
    dropSession(token) {
      sql.exec('DELETE FROM sessions WHERE token=?', token);
    },
    rateLimited(key, max, ms) {
      const now = Date.now();
      const row = sql
        .exec(
          `INSERT INTO rate_limits(key,expires,hits) VALUES(?,?,1)
        ON CONFLICT(key) DO UPDATE SET
          expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END,
          hits=CASE WHEN expires<=? THEN 1 ELSE hits+1 END RETURNING hits`,
          key,
          now + ms,
          now,
          now,
        )
        .one();
      if (Math.random() < 0.02) sql.exec('DELETE FROM rate_limits WHERE expires<=?', now);
      return row.hits > max;
    },
  };
}
