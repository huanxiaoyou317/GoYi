const {fail}=require('../shared/validation')
const CHILDREN=['bills','packing_items','trip_invites','memberships','reminders','trip_versions']

// Reuse the photo cleanup job for a deleted trip; no new queue or client IDs.
// At most 20 records per call, removing each page so no child cursor is needed.
async function cleanupChildren({db,userId},tripId){
  let remaining=20
  for(const collection of CHILDREN){
    const rows=await db.list(collection,{where:{tripId},orderBy:[['_id','asc']],after:null,limit:remaining})
    if(rows.length)await db.transaction(async tx=>{
      const trip=await tx.get('trips',tripId)
      if(!trip||trip.ownerId!==userId||trip.deletedAt===null)fail('NOT_FOUND')
      for(const row of rows){
        const current=await tx.get(collection,row._id)
        if(current?.tripId===tripId)await tx.remove(collection,row._id)
      }
    })
    remaining-=rows.length
    if(!remaining)return true
  }
  return false
}
module.exports={cleanupChildren}
