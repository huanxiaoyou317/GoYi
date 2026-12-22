const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram'),db=memory(),api=createApi({db,appId:'identity-app',now:()=>1794844800000})
const values=new Map(),calls=[],modals=[],redirects=[]
let actor='alice-openid',offline=false,failClear=false,seq=0
const direct=(who,action,data={},epoch=0)=>api({action,data,epoch,requestId:'identity-direct-'+(++seq)},{APPID:'identity-app',OPENID:who})
const wx={getStorageSync:k=>values.has(k)?structuredClone(values.get(k)):'',setStorageSync:(k,v)=>values.set(k,structuredClone(v)),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),
  showLoading(){},hideLoading(){},showToast(){},showModal:o=>modals.push(o),reLaunch:o=>redirects.push(o.url),setNavigationBarTitle(){},
  cloud:{init(options){assert.equal(options.traceUser,false)},callFunction:async({data})=>{
    calls.push(structuredClone(data))
    if(offline || failClear&&data.action==='user.clear')throw new Error('offline')
    return{result:await api(data,{APPID:'identity-app',OPENID:actor})}
  }}}
global.wx=wx
function loadPage(file){
  const filename=path.join(root,'pages',file);let definition
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,Date,require:name=>require(path.resolve(path.dirname(filename),name))})
  return Object.assign({},definition,{data:structuredClone(definition.data),setData(v){Object.assign(this.data,v)}})
}
function launch(who){
  actor=who
  // A new application process has new module memory but the same device storage.
  for(const filename of Object.keys(require.cache))if(filename.startsWith(path.join(root,'services')+path.sep))delete require.cache[filename]
  let app
  vm.runInNewContext(fs.readFileSync(path.join(root,'app.js'),'utf8'),{App:value=>{app=value},wx,require:name=>require(path.resolve(root,name))})
  app.onLaunch()
  return {user:require(path.join(root,'services/user')),trips:require(path.join(root,'services/trips')),request:require(path.join(root,'services/request')),cache:require(path.join(root,'services/cache'))}
}
const route={name:'本人行程',city:'江门',startDate:'2026-11-18',days:[{items:[]}]}
let aliceTrip,bobTrip,aliceId
test('cold startup confirms identity, failed startup clears cloud caches, and names persist into member views without leaking openid',async()=>{
  values.set('gx_cloud_v1_old-account',{old:{name:'旧缓存'}});offline=true
  const failed=launch('alice-openid')
  await assert.rejects(failed.user.me(),{code:'NETWORK_ERROR'})
  assert.equal(failed.user.current(),null);assert.equal(values.has('gx_cloud_v1_old-account'),false)
  const profile=loadPage('profile/profile.js');await profile.onShow()
  assert.equal(profile.data.connected,false);assert.match(profile.data.connection,/网络/)
  offline=false;await profile.connect(true);assert.equal(profile.data.displayName,'旅行者');assert.equal(profile.data.connected,true)
  profile.editName();profile.nameInput({detail:{value:'  '}});await profile.saveName()
  assert.equal(profile.data.editingName,true);assert.match(profile.data.nameError,/1 到 20/)
  profile.nameInput({detail:{value:'字'.repeat(21)}});await profile.saveName();assert.equal(profile.data.editingName,true)
  profile.nameInput({detail:{value:'江门旅人'}});await profile.saveName();assert.equal(profile.data.displayName,'江门旅人')
  aliceId=failed.user.current().id
  aliceTrip=await failed.trips.create(route,'identity-alice-trip')
  const invite=await failed.request.call('invite.create',{tripId:aliceTrip.id},'identity-alice-invite')
  await direct('bob-openid','invite.accept',{token:invite.token})
  const members=await direct('bob-openid','member.list',{tripId:aliceTrip.id})
  assert.equal(members.data.members[0].displayName,'江门旅人')
  assert.equal(JSON.stringify(members).includes('alice-openid'),false)

  const before=calls.filter(c=>c.action==='user.me').length,again=launch('alice-openid')
  assert.equal((await again.user.me()).displayName,'江门旅人')
  assert.equal(calls.filter(c=>c.action==='user.me').length,before+1)
  const bob=launch('bob-openid');assert.equal((await bob.user.me()).displayName,'旅行者')
  assert.notEqual(bob.user.current().id,aliceId);assert.equal(bob.cache.get(aliceTrip.id),undefined)
  bobTrip=await bob.trips.create({...route,name:'同伴本人行程'},'identity-bob-trip')
  assert.deepEqual((await bob.trips.list('owned')).items.map(t=>t.id),[bobTrip.id])
  assert.equal((await bob.trips.get(aliceTrip.id)).trip.role,'viewer');assert.equal(bob.cache.get(aliceTrip.id),undefined)
  const invited=await bob.request.call('invite.create',{tripId:bobTrip.id},'identity-bob-invite')
  await direct('alice-openid','invite.accept',{token:invited.token})
})
test('confirmed clearing blocks local data before delivery, resumes after restart and removes membership and history',async()=>{
  const session=launch('alice-openid');await session.user.me();await session.trips.get(aliceTrip.id)
  db.put('chat_sessions',aliceId,{version:1,messages:[{text:'私人历史'}],pending:null})
  values.set('quiz_answers',{who:'一家人'});values.set('blindbox_history',['长堤']);values.set('unrelated-setting',true)
  const profile=loadPage('profile/profile.js');await profile.onShow()
  failClear=true;let clearing
  const resume=profile.resumeClear.bind(profile);profile.resumeClear=()=>{clearing=resume();return clearing}
  profile.clearData();assert.equal(clearing,undefined)
  modals.at(-1).success({confirm:false});assert.equal(clearing,undefined)
  profile.clearData();modals.at(-1).success({confirm:true});await clearing
  assert.equal(session.user.current().clearing,true);assert.equal(profile.data.displayName,'旅行者');assert.equal(profile.data.connected,false)
  assert.match(profile.data.clearError,/未全部确认/);assert.equal(redirects.length,0)
  assert.equal([...values.keys()].some(k=>k.startsWith('gx_cloud_v1_')),false)
  assert.equal(values.has('quiz_answers'),false);assert.equal(values.has('blindbox_history'),false)
  const marker=values.get('gx_clear_pending_v1');assert.ok(marker)
  await assert.rejects(session.trips.list('owned'),{code:'DATA_CLEARING'})
  // The offline request has not reached the server; do not claim remote deletion yet.
  assert.equal((await direct('bob-openid','trip.get',{id:aliceTrip.id})).ok,true)

  failClear=false;const resumed=launch('alice-openid');assert.equal((await resumed.user.me()).clearing,true)
  const fresh=loadPage('profile/profile.js');await fresh.onShow()
  assert.equal(redirects.at(-1),'/pages/profile/profile?cleared=1')
  assert.equal(values.has('gx_clear_pending_v1'),false);assert.equal(values.get('unrelated-setting'),true)
  assert.equal(resumed.user.current().displayName,'旅行者');assert.equal(resumed.user.current().clearing,false)
  assert.equal((await resumed.trips.list('owned')).items.length,0);assert.equal((await resumed.trips.list('shared')).items.length,0)
  assert.equal((await resumed.request.call('chat.history')).messages.length,0)
  assert.equal((await direct('bob-openid','trip.get',{id:aliceTrip.id})).error.code,'NOT_FOUND')
  assert.equal((await direct('bob-openid','trip.get',{id:bobTrip.id})).ok,true)
  assert.equal((await direct('bob-openid','member.list',{tripId:bobTrip.id})).data.members.length,1)
  assert.ok(calls.filter(c=>c.action==='user.clear').every(c=>c.requestId===marker.requestId))
})
