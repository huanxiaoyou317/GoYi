const trips=require('./trips')
const entries=require('./entries')
const request=require('./request')
const user=require('./user')
const {SPOTS}=require('../data/spot-data')
const CATEGORIES=['交通','住宿','美食','门票','购物','其他']
const jobsKey=id=>'gx_import_v1_'+id
function date(value){
  const parts=String(value||'').match(/^(20\d\d)[.-](\d{1,2})[.-](\d{1,2})$/)
  if(!parts)throw new Error('请选择完整的出发日期')
  const result=parts[1]+'-'+parts[2].padStart(2,'0')+'-'+parts[3].padStart(2,'0')
  const stamp=Date.parse(result+'T00:00:00Z')
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==result)throw new Error('日期无效')
  return result
}
function text(value,max){
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u001f]/.test(value))throw new Error('旧内容为空或超出长度，请先修正本机记录')
  return value.trim()
}
function sourceRows(){
  return ['gx_trips_v1','jm_itineraries'].flatMap(source=>{
    const rows=wx.getStorageSync(source)||[]
    return Array.isArray(rows)?rows.filter(t=>t && t.id && !['demo-cq','demo-sh'].includes(t.id)).map(t=>({source,key:source+':'+t.id,trip:t})):[]
  })
}
function list(){
  const me=user.current(),jobs=me?wx.getStorageSync(jobsKey(me.id))||[]:[]
  const tomorrow=new Date(Date.now()+32*3600000).toISOString().slice(0,10)
  return sourceRows().map(row=>{
    const job=jobs.find(j=>j.key===row.key)
    let startDate=tomorrow
    try{startDate=date(row.trip.startDate||row.trip.start)}catch(_){}
    return {key:row.key,name:row.trip.name||row.trip.title||'未命名行程',startDate:job?job.route.startDate:startDate,done:!!(job&&job.done),pending:!!job,selected:false}
  })
}
function snapshot(row,startDate){
  const t=row.trip,days=t.days
  if(!Array.isArray(days)||days.length<1||days.length>30||days.reduce((n,d)=>n+(Array.isArray(d.items)?d.items.length:101),0)>100)throw new Error('旧行程须为 1–30 天、最多 100 个地点')
  const route={name:text(t.name||t.title,60),city:text(t.city||(row.source==='jm_itineraries'?'江门':''),40),startDate:date(startDate),note:t.note?text(t.note,1000):'',
    days:days.map(d=>({items:d.items.map(i=>({name:text(i.name,80),spotId:SPOTS.some(s=>s.id===i.spotId)?i.spotId:'',note:i.note?text(i.note,500):''}))}))}
  route.budgetCents=t.budgetCents===undefined?(Number(t.budget||0)===0?0:entries.cents(t.budget)):t.budgetCents
  if(!Number.isSafeInteger(route.budgetCents)||route.budgetCents<0||route.budgetCents>100000000)throw new Error('预算超出范围')
  const bills=(t.bills||[]).map(b=>{
    const category=b.category||b.cat
    if(!CATEGORIES.includes(category))throw new Error('旧账单分类不受支持')
    return {category,amountCents:entries.cents(b.amount),date:date(b.date),note:b.note?text(b.note,100):''}
  })
  const packing=(t.packing||[]).flatMap(g=>g.items.map(i=>({group:text(g.group,30),name:text(i.name,30),checked:i.checked===true})))
  if(bills.length>200||packing.length>200)throw new Error('旧账单或清单超过 200 条')
  return {key:row.key,route,bills,packing,requestId:request.newRequestId(),done:false}
}
async function importTrip(key,startDate){
  const me=await user.me(),storageKey=jobsKey(me.id)
  const check=()=>{
    const current=user.current()
    if(!current||current.id!==me.id||current.epoch!==me.epoch||request.isStale())throw request.error('UNAUTHENTICATED')
    if(current.clearing)throw request.error('DATA_CLEARING')
  }
  check()
  const jobs=wx.getStorageSync(storageKey)||[]
  let job=jobs.find(j=>j.key===key)
  if(!job){
    const row=sourceRows().find(r=>r.key===key)
    if(!row)throw new Error('本机旧行程已不存在')
    job=snapshot(row,startDate);jobs.push(job)
    // Persist the frozen payload before any request so a reload cannot create a second trip.
    wx.setStorageSync(storageKey,jobs)
  }
  if(job.done)return job.cloudId
  const trip=await trips.create(job.route,job.requestId)
  for(const [kind,items] of [['bill',job.bills],['packing',job.packing]])for(let i=0;i<items.length;i++){
    try{await entries.write(kind,'create',{tripId:trip.id,entry:items[i]},'import-'+job.requestId+'-'+kind+'-'+i)}
    catch(e){if(e.code!=='NOT_FOUND')throw e;await trips.get(trip.id)} // Keep deliberately deleted children deleted; a missing parent still fails.
  }
  job.cloudId=trip.id;job.done=true
  check() // Clearing or switching accounts must not restore a late import snapshot.
  wx.setStorageSync(storageKey,jobs)
  return trip.id
}
module.exports={list,importTrip}
