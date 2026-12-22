const user = require('./user')
let revision=0,cleared=0
const changed=new Map()
function key() { const actor = user.current(); return actor && !actor.clearing ? 'gx_cloud_v1_'+actor.id+(actor.epoch?'_'+actor.epoch:'') : null }
function withoutBills(trip) {
  if (!trip._modules || !Object.prototype.hasOwnProperty.call(trip._modules,'bill')) return trip
  const modules = {...trip._modules}; delete modules.bill
  return {...trip,_modules:modules}
}
function read() {
  try {
    const k = key(), records = k ? wx.getStorageSync(k) || {} : {}
    let changed = false
    for (const id of Object.keys(records)) {
      const trip = withoutBills(records[id])
      if (trip !== records[id]) { records[id] = trip; changed = true }
    }
    if (changed) write(records)
    return records
  } catch (_) { return {} }
}
function write(records) { try { const k = key(); if (k) wx.setStorageSync(k,records) } catch (_) {} }
function put(trip,since) {
  if(trip.role!=='owner')return
  const change=changed.get(trip.id)
  if(since!==undefined && (since<cleared || change&&change.removed&&change.at>since))return
  const records=read(),old=records[trip.id]
  if(old && (old.version>trip.version || old.version===trip.version&&old.updatedAt>trip.updatedAt))return
  records[trip.id]=withoutBills({...trip,_modules:trip._modules || (old || {})._modules || {}})
  changed.set(trip.id,{at:++revision,removed:false});write(records)
}
function remove(id) { const records=read();delete records[id];changed.set(id,{at:++revision,removed:true});write(records) }
function clear() { cleared=++revision;changed.clear();write({}) }
function reconcilePage(items,cursor,nextCursor,since) {
  if(since<cleared)return
  const records=read(),ids=new Set(items.map(t=>t.id))
  const compare=(trip,boundary)=>{const [stamp,id]=boundary.split('_');return trip.updatedAt-Number(stamp) || trip.id.localeCompare(id)}
  for(const trip of Object.values(records)){
    if(ids.has(trip.id) || (changed.get(trip.id)||{}).at>since)continue
    // Only the returned page's timestamp/ID interval is authoritative. Later
    // pages and cache writes made while this request was in flight stay intact.
    if((cursor||nextCursor)&&!Number.isFinite(trip.updatedAt))continue
    if((!cursor||compare(trip,cursor)<0)&&(!nextCursor||compare(trip,nextCursor)>=0)){
      delete records[trip.id];changed.set(trip.id,{at:++revision,removed:true})
    }
  }
  write(records)
}
module.exports = {put,remove,clear,reconcilePage,revision:()=>revision,get:id=>read()[id],list:()=>Object.keys(read()).map(id=>read()[id])}
