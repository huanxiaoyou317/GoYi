const request = require('./request')
const user = require('./user')
const cache = require('./cache')
async function get(id) {
  await user.me()
  const since=cache.revision()
  try {
    const trip = await request.call('trip.get',{id})
    cache.put(trip,since)
    return {trip,offline:false}
  } catch (e) {
    if (e.code === 'NETWORK_ERROR' && cache.get(id)) return {trip:cache.get(id),offline:true}
    if (e.code === 'UNAUTHENTICATED') cache.clear()
    else if (e.code !== 'NETWORK_ERROR') cache.remove(id)
    throw e
  }
}
async function list(scope,cursor) {
  await user.me()
  scope = scope || 'owned'
  const since=cache.revision()
  try {
    const result = await request.call('trip.list',{scope,cursor:cursor || '',limit:20})
    if (scope === 'owned') {
      cache.reconcilePage(result.items,cursor,result.nextCursor,since)
      result.items.forEach(trip=>cache.put(trip,since))
    }
    return Object.assign({},result,{offline:false})
  } catch (e) {
    if (e.code === 'NETWORK_ERROR' && scope === 'owned' && cache.list().length) return {items:cache.list().sort((a,b)=>b.updatedAt-a.updatedAt),nextCursor:null,offline:true}
    if (e.code === 'UNAUTHENTICATED' || (scope === 'owned' && ['FORBIDDEN','NOT_FOUND'].indexOf(e.code) >= 0)) cache.clear()
    throw e
  }
}
async function write(action,data,requestId) {
  await user.me()
  const since=cache.revision()
  let trip
  try { trip = await request.call(action,data,requestId) }
  catch (e) {
    if(e.code==='UNAUTHENTICATED')cache.clear()
    else if(data.id&&['NOT_FOUND','FORBIDDEN'].includes(e.code))cache.remove(data.id)
    throw e
  }
  if (action === 'trip.delete') {
    cache.remove(data.id)
    // The server keeps the cleanup job even if this response or follow-up fails.
    if(trip.cleanupPending)try{trip.cleanupPending=(await require('./photos').cleanup(data.id,trip.cleanupCursor||'')).pending}catch(_){}
  }
  else cache.put(trip,since)
  return trip
}
function cleanPlace(place) {
  if (!place || !place.location) return undefined
  const out = {
    address:typeof place.address === 'string' ? place.address : '',
    location:{
      lat:Number(place.location.lat),
      lng:Number(place.location.lng),
      coordinateSystem:place.location.coordinateSystem || 'GCJ-02'
    },
    source:'user-confirmed'
  }
  if (typeof place.providerPoiId === 'string' && place.providerPoiId.trim()) out.providerPoiId = place.providerPoiId.trim()
  return out
}
function cleanEndpoint(endpoint) {
  const place = endpoint && cleanPlace(endpoint.place)
  if (!endpoint || !place || typeof endpoint.name !== 'string' || !endpoint.name.trim()) return undefined
  return {name:endpoint.name.trim(),kind:endpoint.kind === 'hotel' ? 'hotel' : 'custom',place}
}
function cleanItem(item) {
  const place = cleanPlace(item.place)
  const out = {
    name:item.name,
    spotId:place ? '' : (item.spotId || ''),
    note:item.note || '',
    period:item.period || '未定',
    durationMinutes:item.durationMinutes || null
  }
  if (!place && item.poiId) out.poiId = item.poiId
  if (item.kind) out.kind = item.kind
  if (place) out.place = place
  if (item.kind === 'restaurant' && item.meal) out.meal = item.meal
  if (typeof item.plannedArrival === 'string' && item.plannedArrival.trim()) out.plannedArrival = item.plannedArrival.trim()
  return out
}
function cleanDay(day) {
  const out = {items:(day.items || []).map(cleanItem)}
  if (day.routeEndpoints) {
    const endpoints = {}
    const origin = cleanEndpoint(day.routeEndpoints.origin)
    const destination = cleanEndpoint(day.routeEndpoints.destination)
    if (origin) endpoints.origin = origin
    if (destination) endpoints.destination = destination
    if (origin || destination) out.routeEndpoints = endpoints
  }
  if (Array.isArray(day.localFoodIds)) {
    const ids = [...new Set(day.localFoodIds.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()))]
    if (ids.length) out.localFoodIds = ids
  }
  return out
}
function routeOf(trip) {
  const route = {name:trip.name,city:trip.city,startDate:trip.startDate || trip.start.replace(/\./g,'-'),
    routeSchema:2,
    days:(trip.days || []).map(cleanDay)}
  if (trip.budgetCents !== undefined) route.budgetCents = trip.budgetCents
  if (trip.note !== undefined) route.note = trip.note
  return route
}
async function readHistory(action,data) {
  await user.me()
  return request.call(action,data)
}
module.exports = {get,list,routeOf,
  history:id=>readHistory('trip.history',{id}),
  historyPreview:(id,version)=>readHistory('trip.historyPreview',{id,version}),
  suggestPlacement:(id,day,candidate,habits,opts)=>{
    const payload = {id,day,candidate}
    if (habits !== undefined) payload.habits = habits
    if (opts && opts.route !== undefined) payload.route = opts.route
    if (opts && opts.expectedVersion !== undefined) payload.expectedVersion = opts.expectedVersion
    if (opts && opts.draftRevision !== undefined) payload.draftRevision = opts.draftRevision
    return readHistory('trip.suggestPlacement',payload)
  },
  restore:(id,version,expectedVersion,requestId)=>write('trip.restore',{id,version,expectedVersion},requestId),
  sharing:(trip,sharing,id)=>write('trip.updateSharing',{id:trip.id,expectedVersion:trip.version,sharing},id),
  create:(route,id,draftId)=>write('trip.create',draftId?{...route,draftId}:route,id),
  created:draftId=>write('trip.created',{draftId}),
  applyAgentAction:(id,expectedVersion,messageId,index,requestId)=>write('trip.update',{id,expectedVersion,agentAction:{messageId,index}},requestId),
  update:(trip,route,id)=>write('trip.update',{id:trip.id,expectedVersion:trip.version,route},id),
  remove:(trip,id)=>write('trip.delete',{id:trip.id,expectedVersion:trip.version},id)}
