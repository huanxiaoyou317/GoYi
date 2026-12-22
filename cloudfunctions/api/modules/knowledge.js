const {fail,object,text,integer}=require('../shared/validation')
const {knowledge}=require('../shared/knowledge-context')
const districts=['蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
const allItems=()=>[...knowledge.spots.map(p=>({...p,cat:'spot',tags:[]})),...knowledge.pois]
const factFields=['address','location','openingWindows','walking','ticket','parking','verifiedAt']

function summary(p){
  return {id:p.id,name:p.name,district:p.district,cat:p.cat,tags:[...p.tags],summary:p.summary}
}
function details(p){
  // Clone nested facts so consumers cannot mutate the process-wide snapshot.
  const result=structuredClone(p)
  result.sources=[...(result.sources||[]),...Object.values(result.fieldSources||{}).map(source=>({...source,status:'verified'})),...(result.works||[]).flatMap(w=>w.sources||[])]
  result.missing=factFields.filter(field=>result[field]==null||result[field]==='')
  result.unverified=['summary','openHours','suggestedDuration','visitNote','tip',...factFields]
    .filter(field=>result[field]!=null&&!result.fieldSources?.[field])
  if(!result.sources.some(source=>source.status==='verified'&&/^https:\/\//.test(source.url||'')))result.missing.push('sources')
  // No field or verification claim is fabricated when the snapshot lacks it.
  return result
}
async function search({data}){
  const items=allItems()
  object(data,['query','district','cat','tags','limit'])
  const query=data.query===undefined?'':text(data.query,120).toLowerCase()
  const district=data.district===undefined?'':text(data.district,20)
  if(district&&![...districts,'交通'].includes(district))fail('INVALID_INPUT')
  const cat=data.cat===undefined?'':text(data.cat,20)
  if(cat&&!['spot','food','traffic'].includes(cat))fail('INVALID_INPUT')
  const tags=data.tags===undefined?[]:data.tags
  if(!Array.isArray(tags)||tags.length>10)fail('INVALID_INPUT')
  const checkedTags=tags.map(tag=>text(tag,40))
  const limit=data.limit===undefined?20:integer(data.limit,1,20)
  const matches=items.filter(p=>(!district||p.district===district)&&(!cat||p.cat===cat)&&
    checkedTags.every(tag=>p.tags.includes(tag))&&(!query||
      [p.name,p.district,p.summary,p.tip,p.visitNote,...p.tags,...(p.works||[]).map(w=>w.title)]
        .filter(Boolean).join('\n').toLowerCase().includes(query)))
  return {items:matches.slice(0,limit).map(summary),knowledgeVersion:knowledge.version,contentHash:knowledge.contentHash}
}
async function get({data}){
  const byId=new Map(allItems().map(p=>[p.id,p]))
  object(data,['ids'])
  if(!Array.isArray(data.ids)||data.ids.length<1||data.ids.length>12)fail('INVALID_INPUT')
  const ids=[...new Set(data.ids.map(id=>text(id,80)))]
  return {items:ids.filter(id=>byId.has(id)).map(id=>details(byId.get(id))),
    missing:ids.filter(id=>!byId.has(id)),knowledgeVersion:knowledge.version,contentHash:knowledge.contentHash}
}
async function regions({data}){
  const items=allItems()
  object(data,[])
  const count=district=>({district,count:items.filter(p=>p.district===district).length})
  return {regions:districts.map(count),otherRegions:[count('交通')],knowledgeVersion:knowledge.version,contentHash:knowledge.contentHash}
}
module.exports={'knowledge.search':search,'knowledge.get':get,'knowledge.regions':regions}
