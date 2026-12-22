const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const hash=require('../../cloudfunctions/api/shared/hash')
const knowledge=require('../../cloudfunctions/api/knowledge.json')
// Load lazily so a missing implementation is reported by the assertions below.
const rules=()=>require('../../cloudfunctions/api/shared/plan-rules')

test('visit rules follow attributes of new IDs instead of old exclusion lists',()=>{
  const {allowsVisit}=rules()
  assert.equal(allowsVisit({id:'new-hill',planning:{avoidLowWalking:true}},'下午',{lowWalking:true}),false)
  assert.equal(allowsVisit({id:'guifengshan'},'下午',{lowWalking:true}),true)
  assert.equal(allowsVisit({id:'new-museum',planning:{excludedPeriods:['晚上']}},'晚上',{}),false)
  assert.equal(allowsVisit({id:'chencun'},'晚上',{}),true)
  assert.equal(allowsVisit({cat:'traffic'},'上午',{}),false)
  assert.equal(allowsVisit({id:'new-hill',planning:{avoidLowWalking:true}},'下午',{}),true)
})

test('day and half-day rules preserve explicit limits, morning and district restrictions',()=>{
  const {allowsDay,allowsHalfDay}=rules()
  const a={district:'新会区',period:'上午'},b={district:'新会区',period:'下午'},c={district:'蓬江区',period:'上午'}
  assert.equal(allowsDay([a,b,c],{}),true)
  assert.equal(allowsDay([a,b,c],{relaxed:true}),true)
  assert.equal(allowsDay([a,b,c],{lateStart:true}),false)
  assert.equal(allowsDay([a,c],{sameDistrict:true}),false)
  assert.equal(allowsDay([a,b],{sameDistrict:true,lateStart:true,relaxed:true}),true)
  assert.equal(allowsDay([a,b,a,b],{}),true)
  assert.equal(allowsDay([a,b,a,b],{},3),false)
  assert.equal(allowsHalfDay([a,b],.5),false)
  assert.equal(allowsHalfDay([a,c],.5),true)
  assert.equal(allowsHalfDay([a,b],1),true)
})

test('theme scoring uses planning attributes for renamed points',()=>{
  const {preferenceScore}=rules()
  assert.equal(preferenceScore({id:'new-nature',planning:{interests:['nature']}},{interests:['nature']}),1)
  assert.equal(preferenceScore({id:'yamen'},{interests:['nature']}),0)
  assert.equal(preferenceScore({planning:{interests:['history','nature']}},{interests:['history','nature']}),2)
})

test('current snapshot attributes retain legacy walking, evening and blindbox theme decisions',()=>{
  const {allowsVisit,preferenceScore}=rules(),points=[...knowledge.spots,...knowledge.pois]
  assert.deepEqual(points.filter(p=>!allowsVisit(p,'下午',{lowWalking:true})&&p.cat!=='traffic').map(p=>p.id).sort(),['aofengshan','baishuidai','dayanshan','guifengshan','zilicun'])
  assert.deepEqual(points.filter(p=>!allowsVisit(p,'晚上',{})&&p.cat!=='traffic').map(p=>p.id).sort(),['chencun','zilicun'])
  const natureIds=points.filter(p=>preferenceScore(p,{interests:['nature']})).map(p=>p.id)
  for(const id of ['aofengshan','baishuidai','dayanshan','gudou','guifengshan','gulaoshuixiang','xiaoniaotiantang','yamen'])assert.ok(natureIds.includes(id),id)
  const historyIds=points.filter(p=>preferenceScore(p,{interests:['history']})).map(p=>p.id)
  for(const id of ['changdi','chencun','chenshaobai','fengru','gulaoshuixiang','meijiayuan','qimingli','renminhuitang','yamen','zilicun'])assert.ok(historyIds.includes(id),id)
})

test('rule.list returns bounded declarative rules and keeps authentication and epoch checks',async()=>{
  const db=memory(),api=createApi({db,appId:'app'}),call=(data={},extra={},context={APPID:'app',OPENID:'reader'})=>
    api({action:'rule.list',requestId:'rules-request',data,...extra},context)
  const result=await call()
  assert.equal(result.ok,true)
  assert.equal(result.data.knowledgeVersion,knowledge.version)
  assert.ok(result.data.items.some(r=>r.id==='low-walking'&&r.enabled&&r.conditions.preference==='lowWalking'))
  assert.ok(result.data.items.every(r=>typeof r.description==='string'&&r.conditions&&r.params&&r.type))
  assert.equal((await call({id:'low-walking'})).error.code,'INVALID_INPUT')
  assert.equal((await call({}, {}, {})).error.code,'UNAUTHENTICATED')
  db.put('users',hash('app\0reader'),{epoch:1})
  assert.equal((await call()).error.code,'DATA_CLEARED')
  assert.equal((await call({},{epoch:1})).ok,true)
  db.put('users',hash('app\0reader'),{epoch:1,clearing:true})
  assert.equal((await call({},{epoch:1})).error.code,'DATA_CLEARING')
})

test('a legacy cloud knowledge release cannot restore old default stop caps or instruct the model to do so',()=>{
  const {run,current}=require('../../cloudfunctions/api/shared/knowledge-context')
  const snapshot=structuredClone(current())
  snapshot.rules=rules().definitions()
  const capacity=snapshot.rules.find(r=>r.id==='day-capacity')
  capacity.params={max:3,relaxedMax:2}
  capacity.description='每天最多三个点'
  run(snapshot,()=>{
    assert.equal(rules().allowsDay([{},{},{},{}],{relaxed:true}),true)
    assert.deepEqual(rules().windows().normal,[540,1260])
    assert.doesNotMatch(JSON.stringify(rules().list()),/每天最多三个点|relaxedMax/)
  })
  assert.equal(capacity.params.max,3)
})
