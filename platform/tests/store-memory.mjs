// Keeps records in memory. Used by the browser demo and the tests.
export function memoryStore(initial) {
  const s = initial || { recs: {}, counters: {}, logs: [], seq: 0 };
  let chain = Promise.resolve();
  const copy = (x) => structuredClone(x);
  const api = (w) => ({
    all: async (type) => Object.values(w.recs[type] || {}).map(copy),
    put: async (type, r) => {
      (w.recs[type] ||= {})[r.id] = copy(r);
      w.seq++;
    },
    next: async (k) => (w.counters[k] = (w.counters[k] || 0) + 1),
    log: async (e) => {
      w.logs.push(e);
    },
    lastLog: async () => w.logs.at(-1),
    logs: async ({ projectId, limit }) =>
      w.logs
        .filter((e) => !projectId || e.projectId === projectId)
        .slice(-limit)
        .reverse()
        .map(copy),
  });
  return {
    state: s,
    seq: async () => s.seq,
    read: (fn) => fn(api(s)),
    tx(fn) {
      const run = async () => {
        const draft = copy(s);
        const out = await fn(api(draft));
        Object.assign(s, draft);
        return out;
      };
      const p = chain.then(run);
      chain = p.catch(() => {});
      return p;
    },
  };
}
