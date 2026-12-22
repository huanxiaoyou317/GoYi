const { fail } = require('./shared/validation')

// The database SDK retries DATABASE_TRANSACTION_CONFLICT itself and, once those
// retries are spent, throws the bare response object instead of an Error. Left
// alone it has no safeCode, so the losing writer of a concurrent edit reports
// INTERNAL_ERROR and the client cannot tell it to re-read and retry.
function transactionConflict(error) {
  if (!error || typeof error !== 'object') return false
  if ((error.code || error.errCode) === 'DATABASE_TRANSACTION_CONFLICT') return true
  return /transaction conflict/i.test(String(error.message || error.errMsg || ''))
}

// Rows strictly after `after` in a compound sort: (a past x) OR (a = x AND b past y) ...
function keyset(cmd,orderBy,after) {
  return cmd.or(orderBy.map(([field,direction],i) => {
    const condition = {}
    for (const [prior] of orderBy.slice(0,i)) condition[prior] = after[prior]
    condition[field] = direction === 'desc' ? cmd.lt(after[field]) : cmd.gt(after[field])
    return condition
  }))
}

function createDatabase(raw) {
  const access = source => ({
    async get(collection,id) {
      const result = await source.collection(collection).doc(id).get()
      return result.data || null
    },
    async set(collection,id,value) {
      const data = { ...value }
      delete data._id
      await source.collection(collection).doc(id).set({data})
    },
    async remove(collection,id) {
      await source.collection(collection).doc(id).remove()
    }
  })
  return {
    ...access(raw),
    transaction(fn) {
      return raw.runTransaction(tx=>fn(access(tx))).catch(error=>{
        if (transactionConflict(error)) fail('CONFLICT')
        throw error
      })
    },
    async list(collection,{where,orderBy,after,limit,atMost={}}) {
      const cmd = raw.command
      const filter={...where,...Object.fromEntries(Object.entries(atMost).map(([field,value])=>[field,cmd.lte(value)]))}
      let query = raw.collection(collection).where(after ? cmd.and([filter,keyset(cmd,orderBy,after)]) : filter)
      for (const [field,direction] of orderBy) query = query.orderBy(field,direction)
      return (await query.limit(limit).get()).data
    },
    async getMany(collection,ids) {
      if (!ids.length) return []
      return (await raw.collection(collection).where({_id:raw.command.in(ids)}).limit(ids.length).get()).data
    }
  }
}
module.exports = { createDatabase }
