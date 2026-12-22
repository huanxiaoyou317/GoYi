// URIs are catalogue keys. A caller cannot turn a URI into a filesystem path.
const resource='viking://resources/goyi/'
const policy='viking://agent/skills/goyi-planning/'
const byKind=(records,kind)=>records.filter(r=>r.kind===kind)
const dated=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value

function createReader(records){
  const ids=new Map(),uris=new Map(),dirs=new Map()
  for(const r of records){
    if(ids.has(r.id)||uris.has(r.uri))throw Error('重复条目 '+r.id)
    ids.set(r.id,r);uris.set(r.uri,r)
    const root=r.uri.startsWith(policy)?policy:resource
    if(!r.uri.startsWith(root)||!r.uri.endsWith('.md')||r.uri.slice(root.length).split('/').some(s=>!s||s==='..'||s==='.'))throw Error('非法 URI '+r.uri)
    let child=r.uri
    while(child!==root){
      const parent=child.replace(/[^/]+\/?$/,'')
      if(!dirs.has(parent))dirs.set(parent,new Set())
      dirs.get(parent).add(child);child=parent
    }
  }
  function evidence(sourceId,locator){
    const source=ids.get(sourceId)
    if(source?.kind!=='source')return null
    const excerpt=source.excerpts.find(item=>item.locator===locator)
    return excerpt?{...excerpt,sourceId,title:source.title,url:source.url}:null
  }
  const byWork=new Map(),byPlace=new Map(),all=byKind(records,'relation')
  const pairs=new Set()
  for(const r of all){
    const key=r.workId+'/'+r.placeId
    if(pairs.has(key)||r.type!=='filmed_at'||ids.get(r.workId)?.kind!=='work'||ids.get(r.placeId)?.kind!=='place')throw Error('关系端点错误 '+r.id)
    pairs.add(key)
    if(!['pending','verified','withdrawn'].includes(r.status))throw Error('关系状态错误 '+r.id)
    const refs=r.evidence.map(e=>evidence(e.sourceId,e.locator))
    if(refs.some(e=>!e)||r.status==='verified'&&(!dated(r.verifiedOn)||!refs.some(e=>e.quote?.trim()&&e.position?.trim()&&e.url)))throw Error('关系缺少证据 '+r.id)
    for(const [map,id] of [[byWork,r.workId],[byPlace,r.placeId]]){
      if(!map.has(id))map.set(id,[])
      map.get(id).push(r)
    }
  }
  // Dated notices describe the day of travel. A failed recheck never erases history.
  const notices=byKind(records,'notice')
  for(const n of notices){
    const ref=evidence(n.sourceId,n.locator)
    if(!ids.has(n.placeId)||!n.field||!ref||!['pending','verified','withdrawn'].includes(n.status)||
       !dated(n.from)||(n.until!=null&&(!dated(n.until)||n.from>n.until))||
       n.status==='verified'&&(!dated(n.verifiedOn)||!ref.quote))throw Error('公告字段错误 '+n.id)
  }
  function notice(placeId,field,day){
    if(!dated(day))return null
    const applicable=notices.filter(n=>n.placeId===placeId&&n.field===field&&n.from<=day&&(!n.until||day<=n.until)&&n.status!=='withdrawn')
    if(!applicable.length)return null
    const values=new Set(applicable.map(n=>n.value))
    const confirmed=values.size===1&&applicable.every(n=>n.status==='verified')
    const maintenance=confirmed&&field==='openHours'&&ids.get(placeId)?.kind==='place'&&applicable.every(n=>n.operatingStatus==='maintenance')
    return {status:confirmed?'verified':'pending',maintenance,text:confirmed?applicable[0].value:'适用公告仍待复核。',sources:applicable.map(n=>evidence(n.sourceId,n.locator))}
  }
  function relations(type,{workId,placeId,district}={}){
    if(type!=='filmed_at')throw Error('未知关系类型')
    const rows=workId?byWork.get(workId)||[]:placeId?byPlace.get(placeId)||[]:all
    return {complete:true,items:rows.filter(r=>(!placeId||r.placeId===placeId)&&(!district||ids.get(r.placeId).district===district))}
  }
  function ls(uri){if(!dirs.has(uri))throw Error('未知目录');return [...dirs.get(uri)].sort()}
  function read(uri,level){
    if(level==='L2'){if(!uris.has(uri))throw Error('未知条目');return uris.get(uri)}
    const children=ls(uri)
    if(level==='L0')return uri+' · '+children.length+' 项'
    if(level!=='L1')throw Error('未知阅读层级')
    return children.map(key=>({uri:key,title:uris.get(key)?.name||uris.get(key)?.title||uris.get(key)?.description||key.split('/').filter(Boolean).at(-1)}))
  }
  function find(kind,name){
    return byKind(records,kind).filter(r=>[r.id,r.title,r.name,...(r.aliases||[])].includes(name)).map(({id,uri})=>({id,uri}))
  }
  function permits(workId,placeId){
    const rule=ids.get('work-theme-match')
    return relations(rule.relationType,{workId,placeId}).items.some(r=>r.status===rule.requiredStatus&&r.workId===workId&&r.placeId===placeId)
  }
  return {ls,read,find,relations,evidence,permits,notice}
}
module.exports={createReader,resource,policy}
