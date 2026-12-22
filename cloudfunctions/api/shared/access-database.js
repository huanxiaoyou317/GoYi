const {fail}=require('./validation')
async function available(db,userId,epoch){
  const user=await db.get('users',userId)
  if(user && user.clearing)fail('DATA_CLEARING')
  if(epoch!==undefined && ((user && user.epoch)||0)!==epoch)fail('DATA_CLEARED')
}
// Read the account lock in the same transaction as writes. A concurrent clear
// conflicts with that read, so the retried transaction cannot write old data back.
function accessDatabase(db,userId,allowClearing=false,epoch=0){
  function access(source){
    return {...source,async get(collection,id){
      const row=await source.get(collection,id)
      if(!row)return row
      if(collection==='trips'){
        const owner=await source.get('users',row.ownerId)
        if(owner && (owner.clearing || (owner.epoch||0)!==(row.ownerEpoch||0)))return {...row,deletedAt:-1}
      }
      if(collection==='memberships' && row.active){
        const member=await source.get('users',row.userId)
        if(member && (member.clearing || (member.epoch||0)!==(row.userEpoch||0)))return {...row,active:false}
      }
      return row
    }}
  }
  async function mask(collection,rows){
    if(!['trips','memberships'].includes(collection))return rows
    const key=collection==='trips'?'ownerId':'userId'
    const ids=[...new Set(rows.map(row=>row[key]))]
    const users=new Map(await Promise.all(ids.map(async id=>[id,await db.get('users',id)])))
    // Keep row positions for stable pagination even when a cleared row is hidden.
    return rows.map(row=>{
      const user=users.get(row[key]),rowEpoch=collection==='trips'?row.ownerEpoch:row.userEpoch
      return user && (user.clearing || (user.epoch||0)!==(rowEpoch||0))?
        {...row,...(collection==='trips'?{deletedAt:-1}:{active:false})}:row
    })
  }
  return {...access(db),
    transaction:fn=>db.transaction(async tx=>{if(!allowClearing)await available(tx,userId,epoch);return fn(access(tx))}),
    async list(collection,query){return (await mask(collection,await db.list(collection,query))).filter(Boolean)},
    async getMany(collection,ids){return (await mask(collection,await db.getMany(collection,ids))).filter(Boolean)}
  }
}
module.exports={accessDatabase,available}
