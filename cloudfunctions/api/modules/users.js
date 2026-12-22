const { object, text } = require('../shared/validation')

async function me({ db, now, userId, data }) {
  object(data, [])
  return db.transaction(async tx => {
    let user = await tx.get('users', userId)
    if (!user) {
      user = { displayName:'旅行者', createdAt:now() }
      await tx.set('users',userId,user)
    }
    return { id:userId,displayName:user.displayName,clearing:!!user.clearing,epoch:user.epoch||0 }
  })
}

async function update({ db, now, userId, data }) {
  object(data,['displayName'])
  const displayName = text(data.displayName,20)
  return db.transaction(async tx => {
    const old = await tx.get('users',userId) || {createdAt:now()}
    await tx.set('users',userId,{...old,displayName,updatedAt:now()})
    return {id:userId,displayName,epoch:old.epoch||0}
  })
}
module.exports = { 'user.me':me, 'user.update':update }
