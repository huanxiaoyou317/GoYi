const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const hash=require('../../cloudfunctions/api/shared/hash')
const snapshot=require('../../cloudfunctions/api/knowledge.json')
function setup(){
  const db=memory(),api=createApi({db,appId:'app'});let sequence=0
  const call=(action,data={},extra={},context={APPID:'app',OPENID:'reader'})=>api({action,data,requestId:'knowledge-'+(++sequence),...extra},context)
  return {db,call}
}

test('knowledge search combines filters, searches filming works and bounds summaries',async()=>{
  const {call}=setup()
  const all=await call('knowledge.search')
  assert.equal(all.ok,true)
  assert.equal(all.data.items.length,Math.min(20,snapshot.spots.length+snapshot.pois.length))
  assert.equal(all.data.knowledgeVersion,snapshot.version)
  assert.equal('narration' in all.data.items[0],false)
  const food=await call('knowledge.search',{district:'新会区',cat:'food',query:'烧鹅',tags:['老字号'],limit:1})
  assert.deepEqual(food.data.items.map(p=>p.id),['gujingshae'])
  const film=await call('knowledge.search',{district:'蓬江区',query:'狂飙',cat:'spot'})
  assert.deepEqual(film.data.items.map(p=>p.id),['changdi'])
  assert.equal((await call('knowledge.search',{tags:['老字号','不存在']})).data.items.length,0)
  assert.equal((await call('knowledge.search',{query:'没有此地点'})).data.items.length,0)
  assert.equal((await call('knowledge.search',{limit:1})).data.items.length,1)
})

test('knowledge details preserve requested order, sources and explicit fact gaps without demo coordinates',async()=>{
  const {call}=setup()
  const result=await call('knowledge.get',{ids:['traffic-from-gz','changdi','unknown','traffic-from-gz']})
  assert.equal(result.ok,true)
  assert.equal(result.data.knowledgeVersion,snapshot.version)
  assert.deepEqual(result.data.items.map(p=>p.id),['traffic-from-gz','changdi'])
  assert.deepEqual(result.data.missing,['unknown'])
  const [poi,spot]=result.data.items
  assert.ok(poi.sources.every(s=>!s.url&&s.status==='pending'))
  assert.ok(poi.missing.includes('sources'))
  assert.ok(spot.sources.some(s=>s.url==='https://www.pjq.gov.cn/jrpj/pjly/content/post_3546953.html'))
  assert.equal(spot.works[0].title,'狂飙')
  assert.ok(spot.unverified.includes('openHours'))
  for(const item of result.data.items){
    assert.equal('location' in item,false)
    for(const field of ['location','openingWindows','walking','ticket','parking','verifiedAt'])assert.ok(item.missing.includes(field))
  }
  spot.works[0].title='changed by caller'
  assert.equal((await call('knowledge.get',{ids:['changdi']})).data.items[0].works[0].title,'狂飙')
})

test('knowledge regions distinguish geographic coverage from traffic topics',async()=>{
  const {call}=setup(),result=await call('knowledge.regions')
  assert.equal(result.ok,true)
  assert.equal(result.data.knowledgeVersion,snapshot.version)
  assert.equal(result.data.regions.length,7)
  assert.ok(result.data.regions.find(r=>r.district==='蓬江区').count>=3)
  assert.ok(result.data.regions.find(r=>r.district==='鹤山市').count>=3)
  assert.equal(result.data.regions.some(r=>r.district==='交通'),false)
  assert.deepEqual(result.data.otherRegions,[{district:'交通',count:3}])
  const heshanIds=(await call('knowledge.search',{district:'鹤山市'})).data.items.map(p=>p.id)
  for(const id of ['gulaoshuixiang','dayanshan','heshan-yupijiao'])assert.ok(heshanIds.includes(id))
  assert.equal((await call('knowledge.search',{district:'交通',cat:'traffic'})).data.items.length,3)
})

test('new district sights expose user-selected map positions with field evidence',async()=>{
  const {call}=setup()
  const defaults={
    baishuidai:[22.580806,113.108299], chenshaobai:[22.588697,113.148023],
    gulaoshuixiang:[22.824429,112.953318], dayanshan:[22.779626,113.02108],
    fengru:[22.370825,112.389002], aofengshan:[22.19289,112.315388]
  }
  for(const district of ['江海区','鹤山市','恩平市']){
    const found=await call('knowledge.search',{cat:'spot',district})
    assert.ok(found.data.items.length>=2,district)
    const targetIds=found.data.items.map(p=>p.id).filter(id=>Object.hasOwn(defaults,id))
    assert.equal(targetIds.length,2,district)
    const details=await call('knowledge.get',{ids:targetIds})
    for(const item of details.data.items){
      assert.ok(item.address.text.includes(district))
      assert.ok(item.fieldSources.summary.url.startsWith('https://www.jiangmen.gov.cn/'))
      assert.deepEqual(item.location,{lat:defaults[item.id][0],lng:defaults[item.id][1],coordinateSystem:'GCJ-02'})
      assert.match(item.fieldSources.location.label,/腾讯位置服务.*用户确认/)
      assert.equal(item.missing.includes('location'),false)
      assert.ok(item.missing.includes('openingWindows'))
    }
  }
})

test('all seven districts have sourced food themes, never implicit restaurant coordinates',async()=>{
  const {call}=setup()
  const regions=['蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市']
  for(const district of regions){
    const found=await call('knowledge.search',{cat:'food',district})
    assert.ok(found.data.items.length>0,district)
    const details=await call('knowledge.get',{ids:found.data.items.map(p=>p.id)})
    for(const item of details.data.items){
      assert.ok(item.fieldSources.summary.url.startsWith('https://www.jiangmen.gov.cn/'))
      assert.equal(item.location,undefined)
      assert.match(item.tip,/商家|餐厅|面店/)
    }
  }
})

test('knowledge APIs reject unknown fields and malformed filters or bulk IDs',async()=>{
  const {call}=setup()
  for(const data of [{limit:0},{limit:21},{limit:'2'},{query:''},{query:'x'.repeat(121)},{district:'北京'},{cat:'hotel'},
    {tags:'亲子'},{tags:['']},{tags:Array(11).fill('亲子')},{query:{$ne:''}},{userId:'spoof'}]){
    assert.equal((await call('knowledge.search',data)).error.code,'INVALID_INPUT',JSON.stringify(data))
  }
  for(const data of [{},{ids:[]},{ids:Array(13).fill('changdi')},{ids:['']},{ids:[1]},{ids:['x'.repeat(81)]},{ids:['changdi'],limit:1}]){
    assert.equal((await call('knowledge.get',data)).error.code,'INVALID_INPUT',JSON.stringify(data))
  }
  assert.equal((await call('knowledge.regions',{district:'新会区'})).error.code,'INVALID_INPUT')
})

test('knowledge APIs retain platform authentication, account clearing and epoch isolation',async()=>{
  const {call,db}=setup()
  for(const action of ['knowledge.search','knowledge.get','knowledge.regions']){
    const data=action==='knowledge.get'?{ids:['changdi']}:{}
    assert.equal((await call(action,data,{},{})).error.code,'UNAUTHENTICATED')
    assert.equal((await call(action,data,{},{APPID:'wrong',OPENID:'reader'})).error.code,'UNAUTHENTICATED')
    db.put('users',hash('app\0reader'),{epoch:1})
    assert.equal((await call(action,data)).error.code,'DATA_CLEARED')
    assert.equal((await call(action,data,{epoch:1})).ok,true)
    db.put('users',hash('app\0reader'),{epoch:1,clearing:true})
    assert.equal((await call(action,data,{epoch:1})).error.code,'DATA_CLEARING')
    db.put('users',hash('app\0reader'),{epoch:0})
  }
})

test('knowledge reads perform no writes or model calls',async()=>{
  const db=memory()
  db.transaction=()=>{throw new Error('unexpected write')}
  const api=createApi({db,appId:'app',model:()=>{throw new Error('unexpected model call')}})
  for(const action of ['knowledge.search','knowledge.get','knowledge.regions']){
    const result=await api({action,requestId:'readonly-test',data:action==='knowledge.get'?{ids:['changdi']}:{}},{APPID:'app',OPENID:'reader'})
    assert.equal(result.ok,true)
  }
})
