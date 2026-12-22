const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram'),event=data=>({currentTarget:{dataset:data}})
const field=(name,value)=>({...event({field:name}),detail:{value}})
const settle=()=>new Promise(resolve=>setImmediate(resolve))
async function setup(){
  const storage=new Map(),calls=[],navigation=[],modals=[],toasts=[];let seq=0
  const h={time:1794844800000,actor:'alice',hold:'',failAfter:'',storage,calls,navigation,modals,toasts}
  const api=createApi({db:memory(),appId:'auxiliary-flow',now:()=>h.time})
  h.direct=async(action,data={},actor=h.actor)=>{
    const result=await api({action,data,requestId:'aux-direct-'+(++seq)},{APPID:'auxiliary-flow',OPENID:actor})
    assert.equal(result.ok,true,JSON.stringify(result));return result.data
  }
  const wx={getStorageSync:k=>structuredClone(storage.get(k)||''),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),getStorageInfoSync:()=>({keys:[...storage.keys()]}),
    hideShareMenu(){},setNavigationBarTitle(){},showLoading(){},hideLoading(){},stopPullDownRefresh(){},vibrateShort(){},nextTick:fn=>fn(),pageScrollTo:o=>navigation.push(o.selector),
    showToast:o=>toasts.push(o.title),showModal:o=>modals.push(o),navigateTo:o=>navigation.push(o.url),redirectTo:o=>navigation.push(o.url),reLaunch:o=>navigation.push(o.url),switchTab:o=>navigation.push(o.url),navigateBack:o=>o.fail(),
    cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data));const result=await api(data,{APPID:'auxiliary-flow',OPENID:h.actor})
      if(h.hold===data.action){h.hold='';await new Promise(resolve=>{h.release=resolve})}
      if(h.failAfter===data.action){h.failAfter='';throw new Error('network response lost')}
      return {result}
    }}}
  global.wx=wx
  for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
  for(const name of ['user','trips','reminders','chat'])h[name]=require(path.join(root,'services',name))
  await h.user.me()
  h.date=n=>new Date(h.time+8*3600000+n*86400000).toISOString().slice(0,10)
  h.create=(name,n=1)=>h.trips.create({name,city:'江门',startDate:h.date(n),days:[{items:[]}]},'aux-trip-'+(++seq))
  h.page=async(file,query={},overrides={})=>{
    const filename=path.join(root,'pages',file+'.js');let definition
    class Clock extends Date{static now(){return h.time}}
    const math=Object.create(Math);math.random=()=>0
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,Date:Clock,Math:math,setInterval:fn=>{h.tick=fn;return 1},clearInterval:()=>{h.tick=null},require:name=>overrides[name]||require(path.resolve(path.dirname(filename),name))})
    const p=Object.assign({},definition,{data:structuredClone(definition.data),setData(value){for(const [key,v] of Object.entries(value)){const parts=key.replace(/\[(\d+)\]/g,'.$1').split('.');let obj=this.data;for(const part of parts.slice(0,-1))obj=obj[part];obj[parts.at(-1)]=v}}})
    if(p.onLoad)await p.onLoad(query);if(p.onShow)await p.onShow();return p
  }
  return h
}

test('home uses every owned page for the nearest three dates and imports only selected real legacy trips without duplicates',async()=>{
  const h=await setup();for(let i=0;i<25;i++)await h.create('未来行程'+i,i+4)
  const near=await h.create('明天',1),today=await h.create('今天',0),second=await h.create('后天',2);await h.create('已出发',-1)
  await h.direct('trip.create',{name:'他人的今天',city:'江门',startDate:h.date(0),days:[{items:[]}]},'bob')
  const legacy={id:'mine',name:'本机旧计划',city:'江门',start:'2026.11.18',budget:12.34,note:'旧备注',days:[{items:[{name:'长堤',spotId:'changdi'}]}],bills:[{cat:'美食',amount:0.1,date:'2026.11.18',note:'旧茶钱'}],packing:[{group:'证件',items:[{name:'身份证',checked:true}]}],photos:['demo-image'],members:[{name:'demo-member'}]}
  h.storage.set('gx_trips_v1',[{id:'demo-cq'},{id:'demo-sh'},legacy]);h.storage.set('jm_itineraries',[{id:'old-jm',title:'另一旧计划',days:[{items:[]}]}])
  const p=await h.page('home/home');assert.equal(p.data.trips.map(t=>t.id).join(','),[today.id,near.id,second.id].join(','));assert.equal(p.data.trips.map(t=>t.until).join(','),'0,1,2')
  assert.equal(p.data.legacy.length,2);p.goImport();p.selectImport({detail:{value:['gx_trips_v1:mine']}})
  h.failAfter='bill.create';await p.importSelected();assert.match(p.data.importError,/续传/)
  p.selectImport({detail:{value:['gx_trips_v1:mine']}});await p.importSelected()
  assert.equal(p.data.legacy.find(r=>r.key==='gx_trips_v1:mine').done,true);assert.equal(p.data.legacy.find(r=>r.key==='jm_itineraries:old-jm').done,false)
  const imported=(await h.direct('trip.list',{limit:50})).items.find(t=>t.name==='本机旧计划');assert.ok(imported);assert.equal(imported.budgetCents,1234)
  assert.equal((await h.direct('bill.list',{tripId:imported.id})).items.length,1);assert.equal((await h.direct('packing.list',{tripId:imported.id})).items[0].checked,true)
  assert.equal((await h.direct('member.list',{tripId:imported.id})).members.length,1);assert.equal(h.storage.get('gx_trips_v1').length,3)
  p.goTopic(event({id:1}));await h.page('explore/explore');assert.equal(h.navigation.at(-1),'#grp-1')
  p.goCreate();assert.equal(h.navigation.at(-1),'/pages/create/create');p.openTrip(event({id:near.id}));assert.equal(h.navigation.at(-1),'/pages/cloud-trip/cloud-trip?id='+near.id)
})

test('quiz selections produce only supported AI tags, result action only prefills, and clearing removes local answers',async()=>{
  const h=await setup(),profile=await h.page('profile/profile')
  assert.ok(profile.data.menus.some(m=>m.name==='偏好设置'))
  profile.tapMenu(event({k:'偏好设置'}))
  assert.equal(h.navigation.at(-1),'/pages/quiz/quiz')
  const quiz=await h.page('quiz/quiz')
  quiz.onSlide({detail:{value:3}});quiz.next();quiz.tapExpect(event({i:0}));assert.equal(quiz.data.q2[0].v,100);quiz.next()
  quiz.toggleBubble(event({i:1}));quiz.next();quiz.toggleStrike(event({v:'行程太满'}));quiz.next();quiz.toggleCare(event({i:4}));quiz.finish()
  assert.equal(h.storage.get('quiz_answers').who,'一家人')
  const result=await h.page('result/result');assert.ok(JSON.stringify(result.data.lines).includes('会带宠物'));result.go()
  const ai=await h.page('ai/ai');assert.match(ai.data.input,/参考我选择的旅行偏好.*确认需求后生成行程草稿/);assert.equal(h.calls.some(c=>c.action==='chat.send'),false)
  const request=h.chat.question('帮我安排江门两日游',0)
  assert.equal(request.preferences.family,true);assert.equal(request.preferences.restWeight,100)
  assert.equal(JSON.stringify(request).includes('会带宠物'),false);assert.equal(JSON.stringify(request).includes('认识新朋友'),false);assert.equal('answers' in request,false)
  result.redo();assert.equal(h.navigation.at(-1),'/pages/quiz/quiz')
  const skipped=await h.page('quiz/quiz')
  assert.equal(skipped.data.q2[0].v,100)
  assert.equal(skipped.data.q5[4].on,true)
  for(let i=0;i<skipped.data.steps.length;i++)skipped.skip();const empty=await h.page('result/result');assert.equal(empty.data.lines.length,1)
  await h.user.clear();assert.equal(h.storage.has('quiz_answers'),false);assert.equal(h.storage.has('taste_done'),false)
})

test('blindbox history viewing cannot change the excluded last draw and far results remain manual-only',async()=>{
  const h=await setup(),{SPOTS}=require('../../miniprogram/data/spot-data'),p=await h.page('blindbox/blindbox')
  p.data.history=[{kind:'jm',name:SPOTS[0].name,emoji:SPOTS[0].emoji},{kind:'jm',name:SPOTS[1].name,emoji:SPOTS[1].emoji}]
  p.tapHistory(event({n:SPOTS[1].name}));p.open();const tick=h.tick
  p.setType(event({t:'far'}));p.tapHistory(event({n:SPOTS[0].name}));assert.equal(p.data.type,'jm')
  for(let i=0;i<8;i++)tick();assert.notEqual(p.data.result.name,SPOTS[0].name)
  p.goListen();assert.equal(h.navigation.at(-1),'/pages/spot/spot?id='+p.data.result.id)
  p.aiArrange();const ai=await h.page('ai/ai');assert.equal(ai.data.input,'帮我安排「'+p.data.result.name+'」的江门2日游');assert.equal(h.calls.some(c=>c.action==='chat.send'),false)
  p.setType(event({t:'far'}));p.open();const farTick=h.tick;for(let i=0;i<8;i++)farTick()
  const city=p.data.result.name,count=h.navigation.length;p.aiArrange();assert.equal(h.navigation.length,count);p.customPlan()
  assert.equal(h.navigation.at(-1),'/pages/create/create?city='+encodeURIComponent(city));const create=await h.page('create/create',{city});assert.equal(create.data.city,city);assert.equal(create.data.attractions.length,0)
  assert.ok(p.data.history.length<=3);assert.equal(h.storage.get('blindbox_history').length,p.data.history.length)
  p.open();p.onHide();assert.equal(h.tick,null);assert.equal(p.data.rolling,false)
})

test('memo page saves in Beijing time without notification claims, retries, toggles, expires and follows trip deletion',async()=>{
  const h=await setup(),trip=await h.create('关联行程'),p=await h.page('reminder/reminder',{id:trip.id})
  p.startAdd();assert.equal(p.data.form.tripId,trip.id);p.field(field('note','收拾行李'));h.failAfter='reminder.create';await p.saveForm()
  assert.equal(p.data.uncertain,true);p.field(field('note','不能改掉未确认内容'));assert.equal(p.data.form.note,'收拾行李')
  await p.saveForm();assert.equal(p.data.reminders.length,1);assert.equal(p.data.reminders[0].statusLabel,'未开启微信通知');assert.equal(p.data.uncertain,false)
  const writes=h.calls.filter(c=>c.action==='reminder.create');assert.equal(writes[0].requestId,writes[1].requestId)
  const row=p.data.reminders[0];assert.equal(row.scheduledAt,Date.parse(p.data.reminders[0].time.replace(' ','T')+':00+08:00'))
  await p.toggleOn(event({id:row.id}));assert.equal(p.data.reminders[0].statusLabel,'已关闭');await p.toggleOn(event({id:row.id}));assert.equal(p.data.reminders[0].enabled,true)
  p.startAdd();p.setPlan({detail:{value:0}});p.field(field('note','不关联'));await p.saveForm();assert.equal(p.data.reminders.length,2)
  assert.equal((await h.direct('reminder.list',{},'bob')).items.length,0)
  const current=(await h.trips.get(trip.id)).trip;await h.trips.remove(current,'delete-memo-trip');await p.load();assert.equal(p.data.reminders.length,1);assert.equal(p.data.reminders[0].note,'不关联')
  h.time=p.data.reminders[0].scheduledAt;await p.load();assert.equal(p.data.reminders[0].statusLabel,'已过期')
  h.time+=7*86400000;await p.load();assert.equal(p.data.reminders.length,0)
  assert.equal([...h.storage.keys()].some(k=>k.includes('reminder')),false)
})

test('late legacy import and memo save complete without writing unloaded pages',async()=>{
  const h=await setup();h.storage.set('jm_itineraries',[{id:'local',title:'继续导入',days:[{items:[]}]}])
  const home=await h.page('home/home');home.selectImport({detail:{value:['jm_itineraries:local']}});h.hold='trip.create';const importing=home.importSelected();await settle()
  home.onUnload();home.setData=()=>{throw new Error('unloaded home')};h.release();await importing
  const memo=await h.page('reminder/reminder');memo.startAdd();memo.field(field('note','继续保存'));h.hold='reminder.create';const saving=memo.saveForm();await settle()
  memo.onUnload();memo.setData=()=>{throw new Error('unloaded memo')};h.release();await saving
  assert.equal((await h.reminders.list()).length,1);assert.equal(h.toasts.length,0)
})

test('profile links reach overview, real-name limits and each expandable help section; unloaded name saves remain safe',async()=>{
  const h=await setup();await h.user.update('江门旅人');const profile=await h.page('profile/profile')
  profile.tapMenu(event({k:'行程总览'}));assert.equal(h.navigation.at(-1),'/pages/home/home')
  profile.tapMenu(event({k:'会员权益'}));const pro=await h.page('pro/pro');assert.equal(pro.data.displayName,'江门旅人');assert.equal(pro.data.limits.length,5)
  for(const [sec,k] of ['使用说明','隐私政策','关于 Go 邑'].entries()){
    profile.tapMenu(event({k}));assert.equal(h.navigation.at(-1),'/pages/about/about?sec='+sec)
    const about=await h.page('about/about',{sec:String(sec)});assert.equal(about.data.sections[sec].open,true);about.toggle(event({i:sec}));assert.equal(about.data.sections[sec].open,false)
  }
  profile.editName();profile.nameInput({detail:{value:'更名后'}});h.hold='user.update';const saving=profile.saveName();await settle()
  profile.onUnload();profile.setData=()=>{throw new Error('unloaded profile')};h.release();await saving;assert.equal((await h.user.me()).displayName,'更名后')
})
