const test=require('node:test')
const assert=require('node:assert/strict')
const {validateView}=require('../../cloudfunctions/api/shared/agent-view')
const knowledge=require('../../cloudfunctions/api/modules/knowledge')
const conditions={span:1,region:'新会区',transport:'drive'}
const plan={layout:'plan',slots:{title:'轻松游览',days:[[{id:'chencun',period:'上午'}]]}}
async function evidence(ids=['chencun']){
  return [{action:'knowledge.get',args:{ids},result:await knowledge['knowledge.get']({data:{ids}})}]
}
test('plan resolves names, sources and warnings only from this run and creates a saveable draft',async()=>{
  const result=validateView(plan,await evidence(),conditions,{})
  assert.equal(result.view.slots.days[0].items[0].name,'新会陈皮村')
  assert.equal(result.draft.days[0].items[0].spotId,'chencun')
  assert.equal(result.view.slots.actions[0].kind,'save')
  assert.match(result.view.slots.warnings.join(' '),/自驾/)
})
test('view validator rejects unsupported layouts, slots, size, numbers, names and ungrounded references',async()=>{
  const pool=await evidence()
  for(const candidate of [
    {layout:'html',slots:{}},{layout:'plan',slots:{...plan.slots,html:'hi'}},
    ...['车程 30 分钟','参观长堤历史文化街区','去云海镇','x'.repeat(33000)].map(title=>({layout:'plan',slots:{...plan.slots,title}})),
    {layout:'places',slots:{ids:['yamen']}}
  ])assert.throws(()=>validateView(candidate,pool,conditions,{}),e=>e.safeCode==='AI_INVALID_OUTPUT')
})
test('rules reject wrong district, high-walking visits, and half-day plans with two periods',async()=>{
  const pool=await evidence(['chencun','yamen','zilicun'])
  const validate=(stops,criteria,prefs)=>validateView({layout:'plan',slots:{days:[stops]}},pool,criteria,prefs)
  assert.throws(()=>validate([{id:'zilicun',period:'上午'}],conditions,{}))
  assert.throws(()=>validate([{id:'chencun',period:'上午'},{id:'yamen',period:'下午'}],{span:.5},{}))
  const item=pool[0].result.items[0]
  item.planning={avoidLowWalking:true}
  assert.throws(()=>validate([{id:item.id,period:'上午'}],conditions,{lowWalking:true}))
})
test('numeric grounding checks units and fact categories and understands a verified duration range',async()=>{
  const pool=await evidence()
  for(const title of ['停留0分钟','门票100块','车程60分钟','门票60元']){
    assert.throws(()=>validateView({...plan,slots:{...plan.slots,title}},pool,conditions,{}),e=>e.category==='hallucination.number')
  }
  assert.doesNotThrow(()=>validateView({...plan,slots:{...plan.slots,title:'建议停留60分钟'}},pool,conditions,{}))
})
