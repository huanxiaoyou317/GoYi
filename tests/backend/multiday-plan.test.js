const test=require('node:test')
const assert=require('node:assert/strict')
const {generationPlanner}=require('../../cloudfunctions/api/shared/multiday-plan')
const {localPlan}=require('../../cloudfunctions/api/shared/draft-stops')
const {run,current}=require('../../cloudfunctions/api/shared/knowledge-context')
const {memory}=require('./memory')

const ids=['baishuidai','chenshaobai','dayanshan','gulaoshuixiang']
const source={label:'测试开放安排',url:'https://example.org/hours',verifiedOn:'2026-12-01'}
function fixture(fn){
  const facts=structuredClone(current()),points=ids.map(id=>facts.pois.find(p=>p.id===id))
  const locations=points.map(p=>p.location.lat)
  const calls=[]
  const maps=async(action,args)=>{
    calls.push(action)
    const seconds=(a,b)=>Math.floor(locations.indexOf(a.lat)/2)===Math.floor(locations.indexOf(b.lat)/2)?900:7200
    if(action==='route.matrix')return {seconds:args.points.map(a=>args.points.map(b=>seconds(a,b)))}
    return {durationSeconds:seconds(args.from,args.to)}
  }
  const c={span:2,region:'江门全市',startDate:'2026-12-12',transport:'drive',preferences:{},schedule:{count:4,dailyMax:2,visitMinutes:120,visits:points.map(p=>({name:p.name}))}}
  const prepare=generationPlanner({db:memory(),now:Date.now,userId:'test',maps},performance.now()+15000)
  const input={layout:'plan',slots:{days:[[0,2],[1,3]].map(row=>row.map(i=>({id:ids[i],period:'上午',durationMinutes:60})))}}
  const pool=[{action:'knowledge.get',result:{items:points}}]
  return run(facts,()=>fn({points,c,prepare,input,pool,calls}))
}
test('replace alternating districts and overflowing mornings before presenting a four-stop plan',()=>fixture(async({points,c,prepare,input,pool,calls})=>{
  // Only the second morning is available for the first sight.
  points[0].openingWindows=[
    {date:'2026-12-12',windows:[],source},
    {date:'2026-12-13',windows:[{start:'09:00',end:'11:00'}],source}]
  const result=await prepare(input,pool,c)
  assert.equal(result.draft.days.length,2)
  assert.ok(result.draft.days.flatMap(d=>d.items).every(s=>s.durationMinutes===120))
  assert.deepEqual(result.draft.days.map(d=>new Set(d.items.map(s=>s.poiId))),[new Set(ids.slice(2)),new Set(ids.slice(0,2))])
  assert.equal(result.draft.days[1].items[0].poiId,ids[0])
  assert.deepEqual(result.draft.days.map(d=>d.items.map(s=>s.period)),[['上午','下午'],['上午','下午']])
  assert.equal(calls.filter(x=>x==='route.matrix').length,1)
  assert.doesNotMatch(result.routeCheck.text,/排不下/)
  assert.doesNotMatch(JSON.stringify(result.draft),/驾车约|durationSeconds/)
}))
test('the same cross-day planner serves fallback and refuses a proven collision between fixed visits',()=>fixture(async({points,c,prepare,input,pool})=>{
  const r=await localPlan(c,'生成草稿',prepare)
  assert.equal(r.draft.days.flatMap(d=>d.items).length,4)
  assert.ok(r.draft.days.some(d=>d.items.some(p=>p.period==='上午')))
  c.schedule.visits=points.map((p,i)=>({name:p.name,...(i<2?{day:1,period:'上午',durationMinutes:120}:{day:2})}))
  await assert.rejects(()=>prepare(input,pool,c),e=>e.category==='schedule')
  const unavailable=await localPlan(c,'生成草稿',prepare)
  assert.equal(unavailable.draft,null)
  assert.match(unavailable.text,/排不下/)
}))

test('new and fallback plans fit four stops even on a relaxed day and keep a user-specified daily maximum',()=>fixture(async({points,c,prepare,input,pool})=>{
  const day={...c,span:1,preferences:{relaxed:true},schedule:{count:4,visits:points.map(p=>({name:p.name})),visitMinutes:60}}
  const slots={days:[input.slots.days.flat()]}
  day.transport='mixed'
  for(const result of [await prepare({layout:'plan',slots},pool,day),await localPlan(day,'生成',prepare)]){
    const d=result.draft.days[0]
    assert.equal(d.items.length,4)
    assert.equal(d.schedule.visits[0].startsAt,'10:00')
    assert.ok(!d.schedule.visits.some(v=>v.openingStatus==='conflict'||(v.endsAt||v.plannedEnd)>'18:00'))
  }
  day.schedule.dailyMax=3
  await assert.rejects(()=>prepare({layout:'plan',slots},pool,day),e=>e.category==='schedule')
  assert.equal((await localPlan(day,'生成',prepare)).draft,null)
}))
test('dense plans keep enough time on later days and use all required points across knowledge batches',async()=>{
  const facts=current()
  const points=[...facts.spots,...facts.pois.filter(p=>p.cat==='spot')].slice(0,13)
  const c={span:3,region:'江门全市',transport:'mixed',preferences:{},schedule:{count:points.length,visits:points.map(p=>({name:p.name}))}}
  const plan=await localPlan(c,'生成',generationPlanner({},performance.now()+10000))
  assert.ok(plan.draft,plan.text)
  assert.deepEqual(new Set(plan.draft.days.flatMap(d=>d.items.map(p=>p.poiId))),new Set(points.map(p=>p.id)))
  assert.ok(plan.draft.days.every(d=>d.items.length&&!d.schedule.visits.some(v=>v.openingStatus==='conflict')))
})
