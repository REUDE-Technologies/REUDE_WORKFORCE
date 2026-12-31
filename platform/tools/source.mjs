// Vercel injects DATABASE_URL into this process only. Read-only HTTPS transactions.
import { neon } from '@neondatabase/serverless';

export function source() {
  const url = new URL(process.env.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname.endsWith('.neon.tech')) {
    throw new Error('The original Neon database connection is required.');
  }
  const sql = neon(url.href, { fetchOptions: { redirect: 'error' } });
  return async (queries) =>
    sql.transaction(
      queries.map(([statement, values = []]) => sql.query(statement, values)),
      {
        isolationLevel: 'RepeatableRead',
        readOnly: true,
        fetchOptions: { signal: AbortSignal.timeout(30000) },
      },
    );
}

export async function inventory(read) {
  const [[row]] = await read([
    [
      `SELECT

    (SELECT COUNT(*)::int FROM reude.records) AS records,
    (SELECT COUNT(*)::int FROM reude.records WHERE type='user') AS users,
    (SELECT COUNT(*)::int FROM reude.records WHERE type='project') AS projects,
    (SELECT COUNT(*)::int FROM reude.logins) AS logins,
    (SELECT COUNT(*)::int FROM reude.activity) AS events,
    (SELECT COUNT(*)::int FROM reude.records WHERE type='file') AS files,
    (SELECT COUNT(*)::int FROM reude.blobs) AS blobs,
    (SELECT COALESCE(SUM(octet_length(data::text)),0)::bigint FROM reude.records) AS record_bytes,
    (SELECT COALESCE(SUM(octet_length(data::text)),0)::bigint FROM reude.activity) AS event_bytes,
    (SELECT COALESCE(SUM(octet_length(data)),0)::bigint FROM reude.blobs) AS file_bytes,
    (SELECT COALESCE(MAX(octet_length(data)),0)::int FROM reude.blobs) AS largest_file`,
    ],
  ]);
  return Object.fromEntries(Object.entries(row).map(([key, count]) => [key, Number(count)]));
}

// The five reads share one snapshot. Neither sessions nor rate-limit state are portable.
export async function extract(read) {
  const [records, counters, logins, activity, blobs] = await read([
    ['SELECT type,id,n::text AS n,data FROM reude.records ORDER BY n::bigint'],
    ['SELECT k,n::text AS n FROM reude.counters ORDER BY k'],
    ['SELECT user_id,hash,must_change FROM reude.logins ORDER BY user_id'],
    ['SELECT seq::text AS seq,project,data FROM reude.activity ORDER BY seq::bigint'],
    ["SELECT id,encode(data,'base64') AS base64 FROM reude.blobs ORDER BY id"],
  ]);
  return { records, counters, logins, activity, blobs };
}
