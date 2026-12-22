const {SPOTS}=require('../data/spot-data')
const {POIS}=require('../data/poi-knowledge')
const points=new Map([...SPOTS,...POIS].map(p=>[p.id,p]))
function overview(items,today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)){
 const footprints=new Map(),regions=new Set();let elapsed=0,started=0
 const records=Array.from(new Map(items.map(t=>[t.id,t])).values()).map(t=>{
  const days=t.days||[],valid=/^20\d{2}-\d{2}-\d{2}$/.test(t.startDate||'')&&Number.isFinite(Date.parse(t.startDate+'T00:00:00Z'))
  const endDate=valid?new Date(Date.parse(t.startDate+'T00:00:00Z')+Math.max(0,days.length-1)*86400000).toISOString().slice(0,10):''
  const state=!valid?'unknown':t.startDate>today?'future':endDate<today?'past':'current'
  if(valid&&t.startDate<=today)started++
  const names=[]
  days.forEach((day,i)=>{
   const date=valid?new Date(Date.parse(t.startDate+'T00:00:00Z')+i*86400000).toISOString().slice(0,10):''
   if(date&&date<=today)elapsed++
   for(const item of day.items||[]){
    if(item.name&&!names.includes(item.name))names.push(item.name)
    if(!date||date>today)continue
    const point=points.get(item.spotId)||points.get(item.poiId),district=item.district||point?.district
    if(district)regions.add(district)
    const name=item.name||point?.name
    if(name){const key=item.spotId||item.poiId||name;const old=footprints.get(key);if(!old||date>old.date)footprints.set(key,{key,name,district:district||t.city||'',date})}
   }
  })
  return {id:t.id,name:t.name||'未命名行程',city:t.city||'地点待补充',startDate:valid?t.startDate:'',endDate,daysCount:days.length,state,status:({past:'已过日期',current:'行程期间',future:'待出发',unknown:'日期待补充'})[state],dateLabel:valid?t.startDate.slice(5).replace('-',' / '):'待定',year:valid?t.startDate.slice(0,4):'',route:names.length?names.join(' · '):'尚未添加地点'}
 }).sort((a,b)=>((b.startDate||'').localeCompare(a.startDate||''))||a.id.localeCompare(b.id))
 records.forEach((r,i)=>r.showYear=i===0||r.year!==records[i-1].year)
 return {records,footprints:Array.from(footprints.values()).sort((a,b)=>b.date.localeCompare(a.date)),stats:{total:records.length,started,days:elapsed,regions:regions.size}}
}
module.exports={overview}
