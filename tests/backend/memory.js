// Serial transactions with rollback, replacing only the external database.
function memory() {
  let records = new Map(), queue = Promise.resolve()
  const key = (c, id) => c + '/' + id
  const clone = x => x == null ? null : structuredClone(x)
  const db = {
    async get(c, id) { return clone(records.get(key(c, id))) },
    async list(c, { where, orderBy, after, limit, atMost={} }) {
      const cmp = (a, b) => {
        for (const [f, dir] of orderBy) if (a[f] !== b[f]) return (a[f] < b[f] ? -1 : 1) * (dir === 'desc' ? -1 : 1)
        return 0
      }
      return [...records.entries()].filter(([k, d]) => k.startsWith(c + '/') &&
        Object.entries(where).every(([f, v]) => d[f] === v) && Object.entries(atMost).every(([f,v])=>d[f]!=null && d[f]<=v))
        .map(([, d]) => clone(d)).filter(d => !after || cmp(d, after) > 0).sort(cmp).slice(0, limit)
    },
    async getMany(c, ids) {
      db.getManyCalls = (db.getManyCalls || 0) + 1
      return ids.map(id => clone(records.get(key(c, id)))).filter(Boolean)
    },
    transaction(fn) {
      const run = queue.then(async () => {
        const before = structuredClone(records)
        try { return await fn({ get: db.get, set: async (c,id,d) => records.set(key(c,id), clone({ ...d, _id:id })),remove:async(c,id)=>records.delete(key(c,id)) }) }
        catch (e) { records = before; throw e }
      })
      queue = run.catch(() => {})
      return run
    },
    put(c,id,d) { records.set(key(c,id), clone({ ...d, _id:id })) }
  }
  return db
}

module.exports = { memory }
