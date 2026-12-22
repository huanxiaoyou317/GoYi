const request=require('./request')
const user=require('./user')
const cache=require('./cache')
const {PACKING_TEMPLATE}=require('../utils/data')
let packingRevision=0
function invalidatePacking(data) {
  packingRevision++
  const trip=data.tripId?cache.get(data.tripId):cache.list().find(t=>t._modules?.packing?.items.some(i=>i.id===data.id))
  if(!trip || !trip._modules?.packing)return
  const modules={...trip._modules};delete modules.packing
  cache.put({...trip,_modules:modules})
}
function cents(value) {
  const s=String(value).trim()
  if(!/^\d{1,7}(\.\d{1,2})?$/.test(s))throw request.error('INVALID_INPUT')
  const parts=s.split('.'),n=Number(parts[0])*100+Number(((parts[1]||'')+'00').slice(0,2))
  if(n<1||n>100000000)throw request.error('INVALID_INPUT')
  return n
}
async function list(kind,trip) {
  await user.me()
  cache.get(trip.id) // Remove bill records left by older versions, including online reads.
  const since=cache.revision()
  const packingSince=packingRevision
  try {
    let cursor='',items=[],result
    do {result=await request.call(kind+'.list',{tripId:trip.id,cursor,limit:50});items=items.concat(result.items);cursor=result.nextCursor} while(cursor)
    const value={...result,items,offline:false}
    if(kind==='packing' && trip.role==='owner' && packingSince===packingRevision){
      const stored=cache.get(trip.id),route=stored&&stored.version>=trip.version?stored:trip
      cache.put({...route,_modules:{...stored?._modules,packing:value}},since)
    }
    return value
  } catch(e) {
    const stored=cache.get(trip.id)
    if(e.code==='NETWORK_ERROR' && kind==='packing' && trip.role==='owner' && stored && stored._modules && stored._modules[kind])return {...stored._modules[kind],offline:true}
    if(e.code==='UNAUTHENTICATED')cache.clear()
    else if(e.code!=='NETWORK_ERROR')cache.remove(trip.id)
    throw e
  }
}
async function write(kind,op,data,id) {
  await user.me()
  if(kind!=='packing' || op==='created')return request.call(kind+'.'+op,data,id)
  // A confirmed or uncertain mutation makes the old checklist unsafe to replay offline.
  const tripId=data.tripId || cache.list().find(t=>t._modules?.packing?.items.some(i=>i.id===data.id))?.id
  invalidatePacking({tripId,id:data.id})
  try{return await request.call(kind+'.'+op,data,id)}
  finally{invalidatePacking({tripId,id:data.id})}
}
async function template(trip) {
  // Stable request IDs allow an interrupted import to resume without duplicate items.
  let index=0
  const confirmed=[]
  for(const group of PACKING_TEMPLATE)for(const name of group.items) {
    const requestId='template-'+trip.id+'-'+index++
    try {confirmed.push(await write('packing','create',{tripId:trip.id,entry:{group:group.group,name,checked:false}},requestId))}
    catch(e){if(e.code!=='NOT_FOUND')throw e} // A deliberately deleted template item stays deleted.
  }
  return confirmed
}
module.exports={list,write,template,cents,created:(kind,tripId,draftId)=>write(kind,'created',{tripId,draftId})}
