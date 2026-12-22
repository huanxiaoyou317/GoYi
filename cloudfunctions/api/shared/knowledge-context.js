const {AsyncLocalStorage}=require('node:async_hooks')
const snapshot=require('../knowledge.json')
const context=new AsyncLocalStorage()
const current=()=>context.getStore()||snapshot
// Property reads resolve against the immutable version bound to this request.
const knowledge=new Proxy({}, {get:(_target,key)=>current()[key]})
function attractions(conditions){
  if(conditions?.foodOnly)return knowledge.pois.filter(p=>p.cat==='food')
  return [...knowledge.spots,...knowledge.pois.filter(p=>p.cat==='spot')]
}
function createReader(db){
 let cached=null
 return async()=>{
  const pointer=await db.get('knowledge_releases','current')
  if(!pointer?.version)require('./validation').fail('KNOWLEDGE_UNAVAILABLE')
  if(cached?.version!==pointer.version)cached=await require('./knowledge-store').readRelease(db,pointer.version)
  return structuredClone(cached)
 }
}
module.exports={knowledge,current,attractions,createReader,run:(facts,fn)=>context.run(facts,fn)}
