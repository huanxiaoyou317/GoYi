const hash = require('../shared/hash')
const { isDeepStrictEqual } = require('node:util')
const { fail, object, text, integer, routeInput, requestToken,userPlace } = require('../shared/validation')
const { requireReadable, requireOwner, tripView, membershipId } = require('../shared/permissions')
const {knowledge} = require('../shared/knowledge-context')
const itinerary = require('../shared/itinerary')

const spotIds = () => new Set(knowledge.spots.map(spot => spot.id))
const HEX_ID = /^[a-f0-9]{64}$/
const OWNED_CURSOR = /^(\d{1,16})_([a-f0-9]{64})$/
const HISTORY_LIMIT = 5

function tripId(data) {
  const id = text(data.id,64,64)
  if (!HEX_ID.test(id)) fail('INVALID_INPUT')
  return id
}
const memberOf = (tx,id,trip,userId) => trip && trip.ownerId !== userId ? tx.get('memberships',membershipId(id,userId)) : null
const versionId = (id,version) => hash('trip-version\0'+id+'\0'+version)
const routeOf = ({name,city,startDate,days,planning,routeSchema}) => ({name,city,startDate,days,...(planning?{planning}:{}),...(routeSchema?{routeSchema}:{})})
function checkFoods(route,previous){
  const allowed=new Set(knowledge.pois.filter(p=>p.cat==='food').map(p=>p.id))
  for(const day of previous?.days||[])for(const id of day.localFoodIds||[])allowed.add(id)
  if(route.days.some(day=>(day.localFoodIds||[]).some(id=>!allowed.has(id))))fail('INVALID_INPUT')
}

function keepPoiIds(before,after) {
  const ids=new Map()
  for(const day of before)for(const item of day.items)if(item.poiId){
    const key=JSON.stringify([item.name,item.spotId])
    if(!ids.has(key))ids.set(key,item.poiId)
    else if(ids.get(key)!==item.poiId)ids.set(key,null)
  }
  return after.map(day=>({...day,items:day.items.map(item=>{
    if(item.place)return item
    const poiId=item.poiId||ids.get(JSON.stringify([item.name,item.spotId]))
    return poiId?{...item,poiId}:item
  })}))
}

function routeChanges(before,after) {
  const fields = ['name','city','startDate'].filter(key=>before[key]!==after[key])
  const days = Array.from({length:Math.max(before.days.length,after.days.length)},(_,i)=>i+1)
    .filter(day=>!isDeepStrictEqual(before.days[day-1],after.days[day-1]))
  return {fields,days}
}

async function archiveRoute(tx,id,trip,next) {
  const route = routeOf(trip)
  const summary = routeChanges(route,routeOf(next))
  if(!summary.fields.length&&!summary.days.length)return
  const snapshot = {version:trip.version,savedAt:trip.routeUpdatedAt??trip.updatedAt,archivedAt:next.updatedAt,summary}
  await tx.set('trip_versions',versionId(id,trip.version),{...snapshot,tripId:id,ownerId:trip.ownerId,route})
  const history=[snapshot,...(trip.routeHistory||[])]
  if(history.length>HISTORY_LIMIT)await tx.remove('trip_versions',versionId(id,history.pop().version))
  next.routeHistory=history
  next.routeUpdatedAt=next.updatedAt
}

async function readVersion(tx,trip,version) {
  if(!trip.routeHistory?.some(row=>row.version===version))fail('TRIP_VERSION_NOT_FOUND')
  const row=await tx.get('trip_versions',versionId(trip._id,version))
  if(!row||row.tripId!==trip._id||row.ownerId!==trip.ownerId||row.version!==version)fail('TRIP_VERSION_NOT_FOUND')
  return row
}

async function history({db,userId,data},preview=false) {
  object(data,preview?['id','version']:['id'])
  const id=tripId(data)
  const version=preview?integer(data.version,1,Number.MAX_SAFE_INTEGER):null
  return db.transaction(async tx=>{
    const trip=await tx.get('trips',id)
    requireReadable(userId,trip,null)
    requireOwner(userId,trip)
    if(!preview)return {currentVersion:trip.version,items:trip.routeHistory||[]}
    const {route,savedAt}=await readVersion(tx,trip,version)
    const currentRoute=routeOf(trip)
    return {version,currentVersion:trip.version,savedAt,route,currentRoute,summary:routeChanges(currentRoute,route)}
  })
}

async function create({ db, now, userId, requestId, data,epoch,planningConditions,planningDays }) {
  object(data,['name','city','startDate','days','budgetCents','note','draftId','routeSchema'])
  const {draftId,...content}=data
  const route = routeInput(content, spotIds(),itinerary.poiIds)
  if(planningConditions){
    const {transport,span,origin}=planningConditions
    route.planning={transport,span,origin:origin??null,knowledgeVersion:knowledge.version,
      ...(planningConditions.preferences?.relaxed?{preferences:{relaxed:true}}:{})}
  }
  const creationId=draftId===undefined ? requestId : requestToken(draftId)
  const id = hash('trip\0' + userId + '\0' + creationId)
  const fingerprint = hash(JSON.stringify(route))
  return db.transaction(async tx => {
    const old = await tx.get('trips',id)
    if (old) {
      if (old.deletedAt !== null) fail('NOT_FOUND')
      if (old.createFingerprint !== fingerprint) fail(draftId && old.createRequestId!==requestId ? 'CONFLICT' : 'IDEMPOTENCY_CONFLICT')
      return tripView(userId,old)
    }
    checkFoods(route)
    if(route.planning)route.days=itinerary.scheduleRoute(route.days,route.planning,route.startDate,planningDays)
    const timestamp=now()
    const trip = { note:'',budgetCents:0,...route, _id:id, ownerId:userId,ownerEpoch:epoch,version:1,sharing:{ bills:false,packing:false,photos:false },
      createdAt:timestamp,updatedAt:timestamp,routeUpdatedAt:timestamp,deletedAt:null,createFingerprint:fingerprint,createRequestId:requestId }
    await tx.set('trips',id,trip)
    return tripView(userId,trip)
  })
}

async function created({db,userId,data}) {
  object(data,['draftId'])
  const id=hash('trip\0'+userId+'\0'+requestToken(data.draftId))
  return db.transaction(async tx=>{
    const trip=await tx.get('trips',id)
    requireReadable(userId,trip,null)
    requireOwner(userId,trip)
    return tripView(userId,trip)
  })
}

async function suggestPlacement({db,userId,data}){
  object(data,['id','day','candidate','habits','route','expectedVersion','draftRevision'])
  const id=tripId(data)
  return db.transaction(async tx=>{
    const trip=await tx.get('trips',id)
    requireReadable(userId,trip,null);requireOwner(userId,trip)
    let basisTrip=trip,draftContext={basedOn:'saved'}
    if(data.route!==undefined){
      const baseVersion=integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)
      const draftRevision=integer(data.draftRevision,0,Number.MAX_SAFE_INTEGER)
      if(baseVersion!==trip.version)fail('CONFLICT')
      const route=routeInput(data.route,spotIds(),itinerary.poiIds)
      checkFoods(route,trip)
      basisTrip={...trip,...route}
      draftContext={basedOn:'draft',draftRevision,draftHash:hash(JSON.stringify(route))}
    }else{
      if(data.draftRevision!==undefined)fail('INVALID_INPUT')
      if(data.expectedVersion!==undefined&&integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)!==trip.version)fail('CONFLICT')
    }
    const day=integer(data.day,1,basisTrip.days.length)
    object(data.candidate,['name','kind','place'])
    text(data.candidate.name,80)
    if(!['restaurant','hotel'].includes(data.candidate.kind))fail('INVALID_INPUT')
    userPlace(data.candidate.place)
    const habits=data.habits===undefined?{}:data.habits
    object(habits,['mealPlacement','hotelUse'])
    if(habits.mealPlacement!==undefined&&!['before-visits','between-visits','after-visits'].includes(habits.mealPlacement))fail('INVALID_INPUT')
    if(habits.hotelUse!==undefined&&!['origin','destination','rest'].includes(habits.hotelUse))fail('INVALID_INPUT')
    return {...require('../shared/placement-suggestions').suggest(basisTrip,day,data.candidate.kind,habits),...draftContext}
  })
}

// Most recently changed first; the cursor carries both sort keys so equal timestamps still page without gaps.
async function listOwned(db, userId, cursor, limit) {
  let after = null
  if (cursor) {
    const match = OWNED_CURSOR.exec(cursor)
    if (!match) fail('INVALID_INPUT')
    after = { updatedAt:Number(match[1]), _id:match[2] }
  }
  const records = await db.list('trips', { where:{ ownerId:userId,deletedAt:null },
    orderBy:[['updatedAt','desc'],['_id','desc']], after, limit:limit+1 })
  const page = records.slice(0,limit)
  const last = page[page.length-1]
  return { items:page.filter(trip=>trip.deletedAt===null).map(trip => tripView(userId,trip)), nextCursor:records.length > limit ? last.updatedAt+'_'+last._id : null }
}

// Pages over membership IDs, then loads the page's trips in one query instead of one read per membership.
async function listShared(db, userId, cursor, limit) {
  if (cursor && !HEX_ID.test(cursor)) fail('INVALID_INPUT')
  const records = await db.list('memberships', { where:{ userId,active:true },
    orderBy:[['_id','asc']], after:cursor ? { _id:cursor } : null, limit:limit+1 })
  const page = records.slice(0,limit)
  const trips = new Map((await db.getMany('trips', page.map(member => member.tripId))).map(trip => [trip._id,trip]))
  const items = []
  for (const member of page) {
    const trip = trips.get(member.tripId)
    if (trip && trip.deletedAt === null && member.active && member.userId === userId) items.push(tripView(userId,trip))
  }
  return { items, nextCursor:records.length > limit ? page[page.length-1]._id : null }
}

async function list({ db, userId, data }) {
  object(data,['cursor','limit','scope'])
  const limit = data.limit === undefined ? 20 : integer(data.limit,1,50)
  const cursor = data.cursor ? text(data.cursor,129) : ''
  const scope = data.scope || 'owned'
  if (!['owned','shared'].includes(scope)) fail('INVALID_INPUT')
  return scope === 'owned' ? listOwned(db,userId,cursor,limit) : listShared(db,userId,cursor,limit)
}

async function get({ db, userId, data }) {
  object(data,['id'])
  const id = tripId(data)
  return db.transaction(async tx => {
    const trip = await tx.get('trips',id)
    requireReadable(userId,trip,await memberOf(tx,id,trip,userId))
    return tripView(userId,trip)
  })
}

// Resolve the button from the owner's server-side message inside the write transaction.
async function applyAgentButton(tx,userId,trip,ref){
  const session=await tx.get('chat_sessions',userId)
  const message=session?.messages.find(m=>m.id===ref.messageId&&m.role==='assistant')
  const button=message?.agentView?.slots.actions?.[ref.index]
  if(!button||!['add','remove'].includes(button.kind)||button.tripId!==trip._id)fail('INVALID_INPUT')
  if(button.version!==trip.version)fail('CONFLICT')
  const days=structuredClone(trip.days),day=days[button.day-1]
  if(!day)fail('CONFLICT')
  if(button.kind==='add'){
    const count=days.reduce((n,d)=>n+d.items.length+Object.keys(d.routeEndpoints||{}).length,0)
    if(count>=100)fail('INVALID_INPUT')
    const checked=routeInput({name:trip.name,city:trip.city,startDate:trip.startDate,days:[{items:[button.item]}]},spotIds(),itinerary.poiIds)
    day.items.push(checked.days[0].items[0])
  }else{
    if(day.items[button.index]?.name!==button.name)fail('CONFLICT')
    day.items.splice(button.index,1)
  }
  if(!trip.planning)return {days}
  const planning={...trip.planning,knowledgeVersion:knowledge.version}
  return {planning,days:itinerary.scheduleRoute(days,planning,trip.startDate,trip.days)}
}
function buttonReference(ref){
  object(ref,['messageId','index'])
  if(!HEX_ID.test(text(ref.messageId,64,64)))fail('INVALID_INPUT')
  integer(ref.index,0,12)
  return ref
}

function mutation(action, field, patchOf) {
  return async ({ db, now, userId, requestId, data }) => {
    object(data, field ? ['id','expectedVersion',field] : ['id','expectedVersion'])
    const id = tripId(data)
    const version = integer(data.expectedVersion,1,Number.MAX_SAFE_INTEGER)
    const input = patchOf ? patchOf(data[field]) : {}
    const fingerprint = hash(JSON.stringify({action,data}))
    return db.transaction(async tx => {
      const trip = await tx.get('trips',id)
      const member = await memberOf(tx,id,trip,userId)
      if (trip && trip.ownerId === userId && trip.lastMutation && trip.lastMutation.requestId === requestId) {
        if (trip.lastMutation.fingerprint !== fingerprint) fail('IDEMPOTENCY_CONFLICT')
        if (action === 'trip.delete') return {id,deleted:true}
        requireReadable(userId,trip,member)
        return tripView(userId,trip)
      }
      requireReadable(userId,trip,member)
      requireOwner(userId,trip)
      if (trip.version !== version) fail('CONFLICT')
      let patch = action==='trip.restore'?(await readVersion(tx,trip,input)).route:input
      if(field==='agentAction'){
        patch=await applyAgentButton(tx,userId,trip,input)
      }else if(action==='trip.update'){
        if(trip.routeSchema===2&&input.routeSchema!==2)fail('CLIENT_UPDATE_REQUIRED')
        checkFoods(input,trip)
        const days=keepPoiIds(trip.days,input.days)
        patch={...input,days}
        if(trip.planning&&isDeepStrictEqual(trip.days.map(({schedule,...day})=>day),days)){
          patch.days=trip.days
        }else if(trip.planning){
          patch.planning={...trip.planning,knowledgeVersion:knowledge.version}
          if(days.length!==trip.days.length)patch.planning.span=days.length
          patch.days=itinerary.scheduleRoute(days,patch.planning,input.startDate,trip.days)
        }
      }
      const next = { ...trip,...patch,version:trip.version+1,updatedAt:now(),lastMutation:{requestId,fingerprint} }
      if(action==='trip.restore'&&!patch.planning)delete next.planning
      if (action === 'trip.delete') {
        next.deletedAt = now()
        const cleanup=await tx.get('photo_cleanup_jobs',id)
        await tx.set('photo_cleanup_jobs',id,{userId,tripId:id,cursor:'',version:(cleanup?.version||0)+1,updatedAt:now()})
        const user=await tx.get('users',userId)
        if(user && user.reminderSlots){
          const slots={...user.reminderSlots}
          for(const [recordId,slot] of Object.entries(slots))if(slot.tripId===id){
            const reminder=await tx.get('reminders',recordId)
            if(reminder && reminder.userId===userId && reminder.tripId===id)
              await tx.set('reminders',recordId,{...reminder,note:'',tripId:'',enabled:false,deletedAt:now(),version:reminder.version+1,lastMutation:null})
            delete slots[recordId]
          }
          await tx.set('users',userId,{...user,reminderSlots:slots})
        }
      }
      if(action==='trip.update'||action==='trip.restore')await archiveRoute(tx,id,trip,next)
      await tx.set('trips',id,next)
      return action === 'trip.delete' ? {id,deleted:true} : tripView(userId,next)
    })
  }
}

function sharingPatch(sharing) {
  object(sharing,['bills','packing','photos'])
  if (!['bills','packing','photos'].every(k=>typeof sharing[k] === 'boolean')) fail('INVALID_INPUT')
  return { sharing:{ bills:sharing.bills,packing:sharing.packing,photos:sharing.photos } }
}

async function remove(context){
  const result=await mutation('trip.delete')(context)
  // Access is already revoked. Keep object deletion retryable after the trip
  // disappears from lists; callers can continue photo.cleanup with its ID.
  try{
    const cleanup=await require('./photos').cleanupJob(context,result.id)
    return {...result,cleanupPending:cleanup.pending||!!cleanup.nextCursor||!!cleanup.more,cleanupCursor:cleanup.nextCursor}
  }catch(_){return {...result,cleanupPending:true,cleanupCursor:''}}
}
module.exports = {
  'trip.create':create,
  'trip.created':created,
  'trip.suggestPlacement':suggestPlacement,
  'trip.list':list,
  'trip.get':get,
  'trip.history':history,
  'trip.historyPreview':context=>history(context,true),
  'trip.restore':mutation('trip.restore','version',value=>integer(value,1,Number.MAX_SAFE_INTEGER)),
  'trip.update':context=>context.data.agentAction!==undefined
    ?mutation('trip.update','agentAction',buttonReference)(context)
    :mutation('trip.update','route',route=>routeInput(route,spotIds(),itinerary.poiIds))(context),
  'trip.updateSharing':mutation('trip.updateSharing','sharing',sharingPatch),
  'trip.delete':remove
}
