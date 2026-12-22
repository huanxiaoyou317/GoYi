const hash=require('./hash')
const {fail,object,text}=require('./validation')
const baseRules=require('./plan-rules').definitions
const {canonical,digest,contentHash}=require('./knowledge-format')
function validate(data){
 object(data,['spots','pois','rules'])
 if(!Array.isArray(data.spots)||!Array.isArray(data.pois)||!Array.isArray(data.rules)||
   data.spots.length+data.pois.length>150||!data.spots.length)fail('INVALID_INPUT')
 const ids=new Set()
 for(const p of [...data.spots,...data.pois]){
  text(p.id,80);text(p.name,80);text(p.district,20);text(p.summary,2000)
  if(ids.has(p.id))fail('INVALID_INPUT')
  require('./knowledge-facts').facts(p)
  ids.add(p.id)
 }
 // Only known rule kinds and bounded numeric parameters; no executable expressions.
 const definitions=baseRules()
 if(data.rules.length!==definitions.length)fail('INVALID_INPUT')
 for(const [index,rule] of data.rules.entries()){
  const base=definitions[index]
  object(rule,['id','type','enabled','description','conditions','params'])
  text(rule.description,300)
  if(rule.id!==base.id||rule.type!==base.type||rule.enabled!==true||canonical(rule.conditions)!==canonical(base.conditions))fail('INVALID_INPUT')
  object(rule.params,Object.keys(base.params))
  for(const [key,value] of Object.entries(base.params)){
   const input=rule.params[key]
   if(typeof value==='number'){
    const max=base.id==='theme-score'?10:value
    if(!Number.isSafeInteger(input)||input<1||input>max)fail('INVALID_INPUT')
   }else if(canonical(input)!==canonical(value))fail('INVALID_INPUT')
  }
 }
 if(Buffer.byteLength(canonical(data))>600000)fail('INVALID_INPUT')
}
async function readRelease(source,version,staged=false){
 const manifest=await source.get('knowledge_releases',version)
 if(!manifest||(!staged&&manifest.status!=='ready')||manifest.version!==version||!Array.isArray(manifest.itemIds)||!Array.isArray(manifest.ruleIds))fail('KNOWLEDGE_UNAVAILABLE')
 const items=await Promise.all(manifest.itemIds.map(id=>source.get('knowledge_items',id)))
 const rules=await Promise.all(manifest.ruleIds.map(id=>source.get('knowledge_rules',id)))
 if(items.some(r=>r?.version!==version)||rules.some(r=>r?.version!==version))fail('KNOWLEDGE_UNAVAILABLE')
 const data={spots:items.filter(r=>r.kind==='spot').map(r=>r.point),pois:items.filter(r=>r.kind==='poi').map(r=>r.point),rules:rules.map(r=>r.rule)}
 if(digest(data)!==version||items.length!==manifest.itemCount||rules.length!==manifest.ruleCount)fail('KNOWLEDGE_UNAVAILABLE')
 return {...data,version,contentHash:contentHash(data)}
}
async function load(db){
 const current=await db.get('knowledge_releases','current')
 if(!current?.version)fail('KNOWLEDGE_UNAVAILABLE')
 return readRelease(db,current.version)
}
const BATCH=4
async function receipt(tx,operation){
 if(!operation)return null
 const row=await tx.get('knowledge_releases',operation.id)
 if(row&&row.fingerprint!==operation.fingerprint)fail('IDEMPOTENCY_CONFLICT')
 return row?.result||null
}
async function finish(tx,result,operation){
 if(operation)await tx.set('knowledge_releases',operation.id,{fingerprint:operation.fingerprint,result})
 return result
}
async function switchVersion(tx,version,expectedVersion,userId,now){
 const current=await tx.get('knowledge_releases','current')
 if((current?.version??null)!==expectedVersion)fail('CONFLICT')
 const manifest=await tx.get('knowledge_releases',version)
 if(manifest?.status!=='ready')fail('KNOWLEDGE_UNAVAILABLE')
 const history=[version,...(current?.history||[]).filter(v=>v!==version)]
 const pending=[...new Set([...(current?.pendingCleanup||[]),...history.slice(5)])].filter(v=>!history.slice(0,5).includes(v))
 await tx.set('knowledge_releases','current',{version,history:history.slice(0,5),pendingCleanup:pending,previousVersion:current?.version??null,publishedBy:userId,publishedAt:now})
 return {version,previousVersion:current?.version??null}
}
async function cleanup(db,operation,orphan){
 return db.transaction(async tx=>{
  const old=await receipt(tx,operation);if(old)return old
  let current=await tx.get('knowledge_releases','current')
  if(orphan){
   if(current?.history?.includes(orphan))fail('CONFLICT')
   current={history:[],pendingCleanup:[],...current}
   if(!current.pendingCleanup.includes(orphan))current.pendingCleanup.push(orphan)
   await tx.set('knowledge_releases','current',current)
  }
  const version=current?.pendingCleanup?.[0]
  if(!version)return finish(tx,{pending:false},operation)
  if(current.history.includes(version))fail('KNOWLEDGE_BUSY')
  const manifest=await tx.get('knowledge_releases',version)
  if(manifest){
   const rows=[...manifest.itemIds.map(id=>['knowledge_items',id]),...manifest.ruleIds.map(id=>['knowledge_rules',id])]
   const cursor=manifest.cleanupCursor||0
   for(const [collection,id] of rows.slice(cursor,cursor+BATCH))await tx.remove(collection,id)
   if(cursor+BATCH<rows.length){
    await tx.set('knowledge_releases',version,{...manifest,status:'deleting',cleanupCursor:cursor+BATCH})
    return finish(tx,{pending:true},operation)
   }
   await tx.remove('knowledge_releases',version)
  }
  const pendingCleanup=current.pendingCleanup.slice(1)
  await tx.set('knowledge_releases','current',{...current,pendingCleanup})
  return finish(tx,{pending:pendingCleanup.length>0},operation)
 })
}
async function drain(db){
 // Bounded to one maximum-sized release per call; failures leave a durable cursor.
 for(let i=0;i<42;i++)if(!(await cleanup(db)).pending)return
}
async function publish(db,data,expectedVersion,userId,now,operation){
 validate(data)
 const version=digest(data)
 const old=await receipt(db,operation)
 if(old){try{await drain(db)}catch(_){}return old}
 const itemIds=[],ruleIds=[],rows=[]
 for(const [kind,points] of [['spot',data.spots],['poi',data.pois]])for(const point of points){
  const id=hash(version+'\0'+point.id);itemIds.push(id)
  rows.push(['knowledge_items',id,{version,kind,point}])
 }
 for(const rule of data.rules){
  const id=hash(version+'\0'+rule.id);ruleIds.push(id)
  rows.push(['knowledge_rules',id,{version,rule}])
 }
 const resumed=await db.transaction(async tx=>{
  const prior=await receipt(tx,operation)
  if(prior)return prior
  if(operation)await tx.set('knowledge_releases',operation.id,{fingerprint:operation.fingerprint})
  const current=await tx.get('knowledge_releases','current')
  if((current?.version??null)!==expectedVersion)fail('CONFLICT')
  if(current?.pendingCleanup?.includes(version))fail('KNOWLEDGE_BUSY')
  if(!await tx.get('knowledge_releases',version))await tx.set('knowledge_releases',version,
   {version,status:'staging',cursor:0,itemIds,ruleIds,itemCount:itemIds.length,ruleCount:ruleIds.length,publishedBy:userId,publishedAt:now})
 })
 if(resumed)return resumed
 let staged=false
 while(!staged)staged=await db.transaction(async tx=>{
  const manifest=await tx.get('knowledge_releases',version)
  if(!manifest)fail('KNOWLEDGE_UNAVAILABLE')
  if(manifest.status==='ready'||manifest.status==='staged')return true
  if(manifest.status!=='staging')fail('KNOWLEDGE_BUSY')
  const cursor=manifest.cursor
  for(const [collection,id,row] of rows.slice(cursor,cursor+BATCH))await tx.set(collection,id,row)
  const done=cursor+BATCH>=rows.length
  await tx.set('knowledge_releases',version,{...manifest,cursor:Math.min(cursor+BATCH,rows.length),status:done?'staged':'staging'})
  return done
 })
 // Staged/ready content is immutable. Verification is outside the pointer transaction.
 await readRelease(db,version,true)
 await db.transaction(async tx=>{
  const manifest=await tx.get('knowledge_releases',version)
  if(!manifest||!['staged','ready'].includes(manifest.status))fail('KNOWLEDGE_UNAVAILABLE')
  await tx.set('knowledge_releases',version,{...manifest,status:'ready'})
 })
 const result=await db.transaction(async tx=>{
  const previous=await receipt(tx,operation);if(previous)return previous
  return finish(tx,await switchVersion(tx,version,expectedVersion,userId,now),operation)
 })
 // Cleanup is independently recoverable and must not make a committed switch look failed.
 try{await drain(db)}catch(_){/* Retry cleanup explicitly or with the same publication request. */}
 return result
}
async function activate(db,version,expectedVersion,userId,now,operation){
 const old=await receipt(db,operation)
 if(old)return old
 await readRelease(db,version)
 return db.transaction(async tx=>{
  const previous=await receipt(tx,operation);if(previous)return previous
  const current=await tx.get('knowledge_releases','current')
  if(!current?.history?.includes(version))fail('KNOWLEDGE_VERSION_NOT_FOUND')
  return finish(tx,await switchVersion(tx,version,expectedVersion,userId,now),operation)
 })
}
module.exports={load,publish,activate,readRelease,cleanup}
