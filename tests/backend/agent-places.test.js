const test=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const context=require('../../cloudfunctions/api/shared/knowledge-context')
const hash=require('../../cloudfunctions/api/shared/hash')
const {memory}=require('./memory')

const question='江门有哪些景点值得一游的'
const scenic=[...context.knowledge.spots,...context.knowledge.pois.filter(p=>p.cat==='spot')]
const reply=JSON.stringify({recommendations:[
  {id:'changdi',basis:'骑楼',reason:'喜欢老城风貌，可以沿途看看骑楼。'},
  {id:'xiaoniaotiantang',basis:'独木成林',reason:'想亲近自然，可以看看榕树独木成林的景象。'},
  {id:'meijiayuan',basis:'商埠空间',reason:'对侨乡生活感兴趣，可以来感受从前的商埠空间。'}
]})

function setup(decision,respond=()=>{throw Error('unavailable')}){
  const db=memory(),calls=[]
  const api=createApi({db,appId:'app',model:async(messages,{phase})=>{
    if(phase==='intent')return JSON.stringify({intent:'places',...decision})
    calls.push({phase,input:JSON.parse(messages[1].content),last:messages.at(-1).content})
    return respond(calls.length)
  }})
  const ask=async(message=question,preferences={})=>{
    const res=await api({action:'agent.run',requestId:'recommend-test',data:{version:0,conversation:true,message,preferences}},
      {APPID:'app',OPENID:'alice'})
    assert.equal(res.ok,true,res.error?.code)
    return res.data
  }
  return {ask,calls,db}
}

test('city-wide places query searches the entire active scenic catalogue and returns grounded reasons in card order',async()=>{
  const {ask,calls}=setup({districts:['江门全市']},()=>reply)
  const session=await ask(question,{includeNearby:false})
  const answer=session.messages.at(-1)
  assert.equal(answer.agentView?.layout,'places',answer.text)
  assert.equal(answer.draft,null)
  assert.equal(session.planning,null)
  assert.equal(answer.choices,undefined)
  assert.equal(calls.length,1)
  assert.equal(calls[0].phase,'places_answer')
  assert.equal(calls[0].input.message,question)
  assert.deepEqual(calls[0].input.candidates.map(p=>p.id).sort(),scenic.map(p=>p.id).sort())
  assert.deepEqual(answer.agentView.slots.places.map(p=>p.id),['changdi','xiaoniaotiantang','meijiayuan'])
  for(const {reason} of JSON.parse(reply).recommendations)assert.ok(answer.text.includes(reason))
  assert.doesNotMatch(answer.text,/补充条件|确认生成|资料版本|缺少可核实/)
  assert.deepEqual(await ask(question,{includeNearby:false}),session)
  assert.equal(calls.length,1)
})

test('city aliases and an unspecified scope do not import filters or edit a previous draft',async()=>{
  for(const districts of [undefined,[],['江门'],['江门市'],['江门全市']]){
    const {ask,db}=setup({districts,placeNames:['江门市']},()=>reply)
    const conditions={span:2,region:'台山市',regions:['台山市'],workId:'unlisted:旧主题',transport:'drive'}
    const draft={title:'台山两日游',conditions,days:[{day:1,items:[]},{day:2,items:[]}]}
    const planning={status:'generated',conditions,draftMessageId:'prior'}
    db.put('chat_sessions',hash('app\0alice'),{version:0,planning,messages:[{role:'assistant',id:'prior',draft}]})
    const session=await ask()
    assert.deepEqual(session.messages[0].draft,draft)
    assert.deepEqual(session.planning,planning)
    assert.match(session.messages.at(-1).text,/独木成林/)
  }
})

test('a city-wide request overrides nearby wording and a recent vision result',async()=>{
  const {ask,db,calls}=setup({districts:[],foodOnly:true})
  db.put('chat_sessions',hash('app\0alice'),{version:0,messages:[
    {role:'assistant',source:'vision_context',id:'prior',subjectId:'chikan',text:'赤坎华侨古镇'}
  ]})
  await ask('不局限于这里附近，推荐江门全市的美食')
  assert.ok(new Set(calls[0].input.candidates.map(p=>p.district)).size>1)
})

test('a named district uses its own POIs first and the city label does not erase explicit districts',async()=>{
  for(const decision of [{districts:['鹤山市']},{districts:['江门全市','鹤山市','鹤山市']},{fields:{region:'鹤山市'}}]){
    const {ask}=setup(decision)
    const answer=(await ask('推荐鹤山的景点')).messages.at(-1)
    assert.ok(answer.agentView?.slots.places.length,answer.text)
    assert.ok(answer.agentView.slots.places.every(p=>p.district==='鹤山市'))
    assert.match(answer.text,/古劳水乡/)
  }
})

test('recommendations near a named POI exclude the anchor and use only the same district when available',async()=>{
  const {ask,calls}=setup({placeNames:['江门古劳水乡旅游区']},()=>reply)
  const answer=(await ask('古劳水乡周边还有什么景点？')).messages.at(-1)
  const points=answer.agentView.slots.places
  assert.ok(points.length>0)
  assert.ok(points.every(p=>p.district==='鹤山市'&&p.id!=='gulaoshuixiang'))
  assert.ok(calls[0].input.candidates.every(p=>p.district==='鹤山市'&&p.id!=='gulaoshuixiang'))
  assert.doesNotMatch(answer.text,/长堤|梅家大院/)
  const unknown=setup({placeNames:['未收录的合成景点']})
  const missing=(await unknown.ask('未收录的合成景点附近呢？')).messages.at(-1)
  assert.equal(missing.agentView,undefined)
  assert.match(missing.text,/景点全名/)
  assert.equal(unknown.calls.length,0)
})

test('empty results retry neighbouring districts and then city-wide, respecting strict limits and the current snapshot',async()=>{
  const ask=(ids,decision={})=>context.run({...context.current(),spots:scenic.filter(p=>ids.includes(p.id)),pois:[]},async()=>{
    const {ask}=setup({districts:['鹤山市'],...decision})
    return (await ask('推荐鹤山的景点')).messages.at(-1)
  })
  const nearby=await ask(['changdi','meijiayuan'])
  assert.match(nearby.text,/鹤山市.*相邻/)
  assert.deepEqual(nearby.agentView.slots.places.map(p=>p.id),['changdi'])
  const city=await ask(['meijiayuan'])
  assert.match(city.text,/鹤山市.*全市/)
  assert.deepEqual(city.agentView.slots.places.map(p=>p.id),['meijiayuan'])
  for(const decision of [{strictRegion:true},{fields:{strictRegion:true}}]){
    const strict=await ask(['changdi'],decision)
    assert.equal(strict.agentView,undefined)
    assert.doesNotMatch(strict.text,/长堤/)
  }
  const partial=await ask(['meijiayuan'],{districts:['台山市','鹤山市']})
  assert.match(partial.text,/鹤山市.*暂/)
  assert.match(partial.text,/梅家大院/)
  assert.equal((await ask([])).agentView,undefined)
})

test('invalid recommendation IDs and unsupported claims get corrective feedback, then local summaries remain available',async()=>{
  for(const invalid of [{id:'invented'},{basis:'编造景点'},{reason:'骑楼门票999元。'},{reason:'骑楼距离此处999公里。'}]){
    const bad=JSON.parse(reply)
    Object.assign(bad.recommendations[0],invalid)
    const {ask,calls}=setup({districts:[]},()=>JSON.stringify(bad))
    const answer=(await ask()).messages.at(-1)
    assert.equal(calls.length,2)
    assert.match(calls[1].last,/recommendations/)
    assert.doesNotMatch(answer.text,/invented|编造景点|999|缺少可核实/)
    const districts=answer.agentView.slots.places.map(p=>p.district)
    assert.ok(districts.length>1)
    assert.equal(new Set(districts).size,districts.length)
    const first=answer.agentView.slots.places[0]
    assert.ok(answer.text.includes(first.summary))
  }
  const {ask}=setup({districts:[]},n=>n===1?'not json':reply)
  assert.match((await ask()).messages.at(-1).text,/想亲近自然/)
})

test('a model can correct distinct errors and quote a verified street feature without inventing a location',async()=>{
  const valid={id:'changdi',basis:'侨乡街巷风貌',reason:'喜欢慢慢逛老城，可以来看看侨乡街巷风貌。'}
  const attempts=[{...valid,id:'fake'},{...valid,basis:'错引'},valid]
  const {ask,calls}=setup({districts:['蓬江区']},n=>JSON.stringify({recommendations:[attempts[n-1]]}))
  const answer=(await ask('蓬江区挑一个值得去的景点')).messages.at(-1)
  assert.equal(calls.length,3)
  assert.match(calls[1].last,/\[0\]\.id/)
  assert.match(calls[2].last,/\[0\]\.basis/)
  assert.ok(answer.text.includes(valid.reason))
  assert.deepEqual(answer.agentView.slots.places.map(p=>p.id),['changdi'])
})
