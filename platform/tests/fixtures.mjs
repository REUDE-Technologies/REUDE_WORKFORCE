// Local-only PostgreSQL fixture. No production URL or account access.
import { PGlite } from '@electric-sql/pglite';
import { randomBytes, scryptSync } from 'node:crypto';
import { SETTINGS } from '../frontend/public/core/config.mjs';
import { FLOWS } from '../frontend/public/core/flows.mjs';
import { createEngine } from '../frontend/public/core/engine.mjs';
import { digest } from '../cloud/snapshot.mjs';

export const owner = {
  id: 'U-001',
  name: 'QA Owner',
  email: 'owner@example.invalid',
  role: 'CEO',
  setupOwner: true,
  title: 'CEO',
  active: true,
  profileDone: true,
  skills: [],
  managerId: null,
};
export const password = randomBytes(21).toString('base64url');
export const previousFile = Buffer.from('%PDF-1.4\nLocal test receipt only\n');

export async function fakeSource() {
  const db = new PGlite();
  await db.exec(`
    CREATE SCHEMA reude;
    CREATE TABLE reude.records(type text,id text,n bigint,data jsonb,PRIMARY KEY(type,id));
    CREATE TABLE reude.counters(k text PRIMARY KEY,n bigint);
    CREATE TABLE reude.activity(seq bigint PRIMARY KEY,project text,data jsonb);
    CREATE TABLE reude.blobs(id text PRIMARY KEY,data bytea);
    CREATE TABLE reude.logins(user_id text PRIMARY KEY,hash text,must_change int);
    CREATE TABLE reude.sessions(token text PRIMARY KEY,user_id text,expires bigint);
    CREATE TABLE reude.rate_limits(key text PRIMARY KEY,expires bigint,hits int);
  `);
  const records = [
    ['setting', SETTINGS],
    ...FLOWS.map((flow) => ['flow', flow]),
    ['user', owner],
    [
      'file',
      {
        id: 'F-abc123',
        name: 'prior.pdf',
        kind: 'Vendor invoice',
        mime: 'application/pdf',
        size: previousFile.length,
        sha: digest(previousFile),
        createdBy: owner.id,
      },
    ],
  ];
  const salt = randomBytes(16);
  const stored = `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
  const engine = createEngine({});
  const events = [];
  await engine.record(owner, 'setup', 'Created an isolated office', {
    lastLog: () => null,
    log: (e) => events.push(e),
  });
  await db.transaction(async (tx) => {
    for (const [i, [type, record]] of records.entries()) {
      await tx.query('INSERT INTO reude.records VALUES($1,$2,$3,$4)', [
        type,
        record.id,
        i + 1,
        JSON.stringify(record),
      ]);
    }
    await tx.query("INSERT INTO reude.counters VALUES('_seq',$1),('U',1)", [records.length]);
    await tx.query('INSERT INTO reude.logins VALUES($1,$2,0)', [owner.id, stored]);
    await tx.query('INSERT INTO reude.activity VALUES(1,null,$1)', [JSON.stringify(events[0])]);
    await tx.query("INSERT INTO reude.blobs VALUES('F-abc123',$1)", [previousFile]);
    await tx.query("INSERT INTO reude.sessions VALUES('not-portable','U-001',9999999999999)");
  });
  const read = (queries) =>
    db.transaction(async (tx) => {
      await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const batches = [];
      for (const [query, params] of queries) batches.push((await tx.query(query, params)).rows);
      return batches;
    });
  return { db, read };
}
