const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
function page(file,services,wxOverrides={},globals={}) {
  let definition
  const filename=path.resolve(__dirname,'../../miniprogram/pages',file)
  const wx={showToast(){},showLoading(){},hideLoading(){},showModal(){},redirectTo(){},switchTab(){},setNavigationBarTitle(){},...wxOverrides}
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,require:name=>services[name] || require(path.resolve(path.dirname(filename),name)),Date,console,...globals})
  return Object.assign({},definition,{data:JSON.parse(JSON.stringify(definition.data)),setData(value){for(const [key,v] of Object.entries(value)){const parts=key.split('.');let obj=this.data;for(const part of parts.slice(0,-1))obj=obj[part];obj[parts[parts.length-1]]=v}}})
}
test('unknown create outcome keeps request ID when the draft is unchanged',async()=>{
  const calls=[],failure=Object.assign(new Error('unconfirmed'),{code:'CLOUD_UNAVAILABLE',uncertain:true})
  let seq=0
  const p=page('create/create.js',{
    '../../services/trips':{routeOf:t=>t,create:async(route,id)=>{calls.push({route,id});if(calls.length===1)throw failure;return{id:'saved'}}},
    '../../services/request':{newRequestId:()=>String(++seq)}
  })
  Object.assign(p.data,{city:'江门',startDate:'2026-11-18',days:2})
  p.mkTrip=()=>({name:'original'})
  await p.saveCloud(false)
  assert.ok(p.pendingCreate)
  await p.saveCloud(false)
  assert.equal(calls[0].id,calls[1].id)
  assert.equal(calls[1].route.name,'original')
})
test('version conflict preserves local draft while fetching latest server version',async()=>{
  const draft={name:'local unsaved',city:'江门',startDate:'2026-11-17',days:[{items:[{name:'新增地点'}]}]}
  const p=page('cloud-trip/cloud-trip.js',{
    '../../services/trips':{update:async()=>{throw Object.assign(new Error('conflict'),{code:'CONFLICT'})},get:async()=>({trip:{id:'t',name:'remote',version:2,role:'owner'},offline:false})},
    '../../services/request':{newRequestId:()=> 'request-001'}
  })
  Object.assign(p.data,{trip:{id:'t',version:1,role:'owner'},editing:true,form:draft,offline:false})
  await p.save()
  assert.equal(p.data.form.name,'local unsaved')
  assert.equal(p.data.editing,true)
  assert.equal(p.data.conflict,true)
  assert.equal(p.data.trip.version,2)
})

test('route editor reorders and moves stops without losing timing or notes',()=>{
  const p=page('cloud-trip/cloud-trip.js',{})
  p.data.form={days:[{items:[{name:'a',period:'上午',durationMinutes:20,note:'保留'},{name:'b'}]},{items:[]}]}
  p.moveSpot({currentTarget:{dataset:{di:0,si:0,step:1}}})
  assert.equal(p.data.form.days[0].items[1].name,'a')
  p.moveDay({currentTarget:{dataset:{di:0,si:1}},detail:{value:'1'}})
  assert.equal(p.data.form.days[1].items[0].note,'保留')
  p.spotField({currentTarget:{dataset:{di:1,si:0,field:'period'}},detail:{value:'2'}})
  assert.equal(p.data.form.days[1].items[0].period,'晚上')
  p.pendingMutation={id:'pending'}
  p.moveSpot({currentTarget:{dataset:{di:0,si:0,step:1}}})
  assert.equal(p.data.form.days[1].items[0].durationMinutes,20)
})
test('profile retains unsaved display name on failure and applies confirmed name',async()=>{
  let fail=true
  const p=page('profile/profile.js',{'../../services/user':{update:async name=>{if(fail)throw new Error('offline');return{displayName:name}}}})
  p.data.connected=true
  p.editName();p.nameInput({detail:{value:'小邑'}})
  await p.saveName();assert.equal(p.data.editingName,true);assert.equal(p.data.nameDraft,'小邑')
  fail=false;await p.saveName();assert.equal(p.data.displayName,'小邑');assert.equal(p.data.editingName,false)
})
test('profile reconnection clears old names, ignores hidden responses and recovers only a confirmed identity',async()=>{
  let respond,fail=false,sweeps=0
  const p=page('profile/profile.js',{
    '../../services/user':{me:()=>new Promise((resolve,reject)=>{respond=value=>fail?reject(new Error('offline')):resolve(value)})},
    '../../services/photos':{sweep:async()=>{sweeps++;return{pending:false}}}
  })
  Object.assign(p.data,{connected:true,displayName:'旧名字',editingName:true,nameDraft:'旧草稿'})
  fail=true;const failed=p.connect(true)
  assert.equal(p.data.displayName,'旅行者');assert.equal(p.data.connected,false)
  respond();await failed
  assert.equal(p.data.nameDraft,'');assert.equal(p.data.editingName,false);assert.equal(p.data.connection,'offline')
  fail=false;const hidden=p.connect(true);p.onHide();respond({id:'old',displayName:'迟到姓名'});await hidden
  assert.equal(p.data.displayName,'旅行者');assert.equal(sweeps,0)
  const fresh=p.onShow();respond({id:'new',displayName:'新名字'});await fresh
  assert.equal(p.data.displayName,'新名字');assert.equal(p.data.connected,true);assert.equal(sweeps,1)
})
test('membership page hides an old display name while reconnecting and exposes retry after failure',async()=>{
  let respond
  const p=page('pro/pro.js',{'../../services/user':{me:()=>new Promise((resolve,reject)=>{respond={resolve,reject}})}})
  p.data.displayName='旧名字'
  const first=p.onShow();assert.equal(p.data.displayName,'旅行者')
  respond.reject(new Error('未能确认身份'));await first;assert.equal(p.data.error,'未能确认身份')
  const second=p.connect();p.onHide();respond.resolve({displayName:'迟到姓名'});await second
  assert.equal(p.data.displayName,'旅行者')
  const third=p.onShow();respond.resolve({displayName:'确认姓名'});await third
  assert.equal(p.data.displayName,'确认姓名');assert.equal(p.data.error,'')
  assert.match(fs.readFileSync(path.resolve(__dirname,'../../miniprogram/pages/pro/pro.wxml'),'utf8'),/bindtap="connect"/)
})
test('trip refresh removes old content before awaiting identity and keeps pagination only for an explicit next page',async()=>{
  let respond
  const p=page('trips/trips.js',{'../../services/trips':{list:()=>new Promise((resolve,reject)=>{respond={resolve,reject}})}})
  Object.assign(p.data,{items:[{id:'private'}],nextCursor:'old',offline:true})
  const failed=p.load();assert.equal(p.data.items.length,0);assert.equal(p.data.nextCursor,null);assert.equal(p.data.offline,false)
  respond.reject(new Error('身份失败'));await failed;assert.equal(p.data.items.length,0)
  const fresh=p.load();respond.resolve({items:[{id:'new'}],nextCursor:'next',offline:false});await fresh
  const more=p.load({type:'tap',currentTarget:{dataset:{more:true}}});assert.equal(p.data.items[0].id,'new')
  respond.resolve({items:[{id:'next'}],nextCursor:null,offline:false});await more
  assert.equal(p.data.items.length,2)
})
test('home clears old trips before refresh and cannot restore a response received after leaving',async()=>{
  const waiting=[]
  const p=page('home/home.js',{'../../services/trips':{list:()=>new Promise(resolve=>waiting.push(resolve))},'../../services/legacy':{list:()=>[]}}, {getStorageSync(){}})
  p.data.trips=[{name:'私人行程'}]
  const first=p.refresh();assert.equal(p.data.trips.length,0)
  p.onHide();const second=p.onShow()
  waiting[0]({items:[{id:'old',name:'旧行程',startDate:'2099-01-01',days:[{}]}]});await first
  assert.equal(p.data.trips.length,0);assert.equal(p.data.loading,true)
  waiting[1]({items:[{id:'fresh',name:'新行程',startDate:'2099-01-01',days:[{}]}]});await second
  assert.equal(p.data.trips[0].id,'fresh')
})

test('profile cleanup prevents duplicate runs and distinguishes pending or failed cleanup from completion',async()=>{
  let release,calls=0
  const service={sweep:()=>{calls++;return new Promise(r=>{release=r})}}
  const p=page('profile/profile.js',{'../../services/photos':service})
  const run=p.resumePhotoCleanup();await p.resumePhotoCleanup();assert.equal(calls,1);assert.equal(p.data.cleanupBusy,true)
  release({pending:true});await run;assert.match(p.data.photoCleanup,/行程内容或照片/);assert.equal(p.data.cleanupBusy,false)
  service.sweep=async()=>{throw new Error('offline')};await p.resumePhotoCleanup();assert.match(p.data.photoCleanup,/暂未确认/)
  service.sweep=async()=>({pending:false});await p.resumePhotoCleanup();assert.equal(p.data.photoCleanup,'')
  let modal
  const trip=page('cloud-trip/cloud-trip.js',{}, {showModal:o=>{modal=o}})
  trip.data.trip={id:'t',role:'owner'};trip.remove()
  assert.match(modal.content,/账单、行李清单、照片和关联备忘/)
})

test('missing audio never starts fake playback and invalid spot shares a safe public page',()=>{
  const p=page('spot/spot.js',{'./narration-assets.js':{}})
  p.onLoad({id:'changdi'})
  assert.equal(p.data.demo,true)
  p.toggle();assert.equal(p.data.pstate,'idle');assert.equal(p.data.pos,0)
  p.goNav() // unverified demo coordinates do not call the missing openLocation mock
  const invalid=page('spot/spot.js',{})
  invalid.onLoad({id:'unknown'})
  assert.equal(invalid.data.notFound,true)
  assert.equal(invalid.onShareAppMessage().path,'/pages/explore/explore')
})

test('bill editor retries uncertain writes with original payload and request id',async()=>{
  const calls=[]
  const p=page('entries/entries.js',{
    '../../services/entries':{cents:()=>10,write:async(kind,op,data,id)=>{calls.push({data,id});if(calls.length===1)throw Object.assign(new Error('timeout'),{uncertain:true})}},
    '../../services/request':{newRequestId:()=> 'entry-request-1'}
  })
  p.tripId='trip';p.load=async()=>{}
  Object.assign(p.data,{trip:{role:'owner'},form:{category:'美食',amount:'0.10',date:'2026-11-17',note:''}})
  await p.save();assert.ok(p.pending);assert.equal(p.data.form.amount,'0.10')
  await p.save();assert.equal(calls[1].id,calls[0].id);assert.equal(calls[1].data.entry.amountCents,10)
  assert.equal(p.pending,null);assert.equal(p.data.form,null)
})
test('packing failed toggle preserves displayed state and revoked refresh clears records',async()=>{
  const p=page('entries/entries.js',{
    '../../services/entries':{write:async()=>{throw Object.assign(new Error('conflict'),{code:'CONFLICT'})}},
    '../../services/trips':{get:async()=>{throw new Error('access revoked')}},
    '../../services/request':{newRequestId:()=> 'entry-request-2'}
  })
  p.tripId='trip'
  Object.assign(p.data,{kind:'packing',trip:{role:'owner'},items:[{id:'i',group:'证件',name:'身份证',checked:false,version:1}]})
  p.pending={op:'update',data:{},id:'entry-request-2'}
  await p.submit()
  assert.equal(p.data.trip,null);assert.equal(p.data.items.length,0);assert.equal(p.data.formError,'conflict')
})

test('uncertain bill edits stay editable but invalid replacement amounts cannot resend the old write',async()=>{
  let calls=0
  const p=page('entries/entries.js',{'../../services/entries':{
    cents:require('../../miniprogram/services/entries').cents,
    write:async()=>{calls++;throw Object.assign(new Error('timeout'),{uncertain:true})}
  }})
  p.tripId='trip';Object.assign(p.data,{trip:{role:'owner'},form:{category:'美食',amount:'1.00',date:'2026-11-17',note:''}})
  const saving=p.save()
  p.field({currentTarget:{dataset:{field:'amount'}},detail:{value:'2.00'}})
  assert.equal(p.data.form.amount,'1.00');await saving
  p.field({currentTarget:{dataset:{field:'amount'}},detail:{value:'invalid'}})
  assert.equal(p.data.form.amount,'invalid');await p.retry()
  assert.equal(calls,1);assert.ok(p.pending);assert.ok(p.data.formError)
})

test('creation conflict lookup cannot display a private record after the page is hidden',async()=>{
  let release,modals=0
  const p=page('entries/entries.js',{'../../services/entries':{created:()=>new Promise(r=>{release=r})}}, {showModal(){modals++}})
  p.creationId='draft-001';Object.assign(p.data,{trip:{role:'owner'},loading:false,conflict:true,form:{note:'保留草稿'}})
  const read=p.reviewConflict();p.onHide()
  release({category:'交通',amountCents:100,date:'2026-11-17',note:'隐私'});await read
  assert.equal(modals,0);assert.equal(p.data.form.note,'保留草稿');assert.equal(p.data.trip,null)
})

test('bill page drops loaded records on hide and an offline refresh while preserving unsaved input',async()=>{
  let offline=false
  const p=page('entries/entries.js',{
    '../../services/trips':{get:async()=>({trip:{id:'t',role:'owner'},offline})},
    '../../services/entries':{list:async()=>{if(offline)throw new Error('网络连接失败，请稍后重试');return {items:[{id:'b',amountCents:30,date:'2026-11-17'}],summary:{totalCents:30}}}}
  })
  p.tripId='t';await p.load();assert.equal(p.data.items.length,1)
  p.data.form={amount:'1.25',note:'未提交草稿'}
  p.onHide();assert.equal(p.data.trip,null);assert.equal(p.data.items.length,0);assert.equal(p.data.summary,null)
  offline=true;p.hidden=false;await p.load()
  assert.match(p.data.error,/网络/);assert.equal(p.data.items.length,0);assert.equal(p.data.form.note,'未提交草稿')
  offline=false;await p.load();assert.equal(p.data.total,'0.30');assert.equal(p.data.form.amount,'1.25')
})

test('public shares open only public pages and a direct spot entry can return to the guide',()=>{
  const ai=page('ai/ai.js',{})
  ai.data.messages=[{content:'不分享私人对话'}];ai.data.tripId='private-trip'
  assert.deepEqual(JSON.parse(JSON.stringify(ai.onShareAppMessage())),{title:'Go 邑 · 江门影视粤语导览与行程助手',path:'/pages/ai/ai'})
  const explore=page('explore/explore.js',{})
  assert.equal(explore.onShareAppMessage().title,'跟着《狂飙》《让子弹飞》游江门 · 粤语讲解')
  assert.equal(explore.onShareAppMessage().path,'/pages/explore/explore')
  let target
  const spot=page('spot/spot.js',{'./narration-assets.js':{}},{switchTab:o=>{target=o.url}})
  spot.onLoad({scene:'CD'});spot.backToList()
  assert.equal(target,'/pages/explore/explore')
  assert.equal(spot.onShareAppMessage().path,'/pages/spot/spot?id=changdi')
  assert.match(fs.readFileSync(path.resolve(__dirname,'../../miniprogram/pages/spot/spot.wxml'),'utf8'),/<button bindtap="backToList">返回景点导览<\/button>/)
  let hidden=false
  const trip=page('cloud-trip/cloud-trip.js',{}, {hideShareMenu(){hidden=true}})
  trip.onLoad({id:'private-trip'});assert.equal(hidden,true);assert.equal(trip.onShareAppMessage,undefined)
})

test('member invitation response loss retries one request and never shares before receiving a token',async()=>{
  const calls=[]
  const p=page('members/members.js',{
    '../../services/members':{call:async(action,data,id)=>{calls.push({action,data,id});if(calls.length===1)throw Object.assign(new Error('timeout'),{uncertain:true});return{id:'inv',token:'token',expiresAt:Date.now()+86400000}}},
    '../../services/request':{newRequestId:()=> 'invite-request'}
  })
  p.tripId='trip';p.data.loading=false;p.data.trip={id:'trip',name:'行程',role:'owner'};p.load=async()=>{}
  assert.equal(p.onShareAppMessage().path,'/pages/explore/explore')
  await p.run('invite.create',{tripId:'trip'})
  assert.ok(p.pending)
  await p.run('invite.create',{tripId:'changed'})
  assert.equal(calls[1].id,calls[0].id);assert.equal(calls[1].data.tripId,'trip')
  assert.equal(p.onShareAppMessage().path,'/pages/invite/invite?token=token')
  p.data.trip.role='viewer';assert.equal(p.onShareAppMessage().path,'/pages/explore/explore')
})
test('member refresh rejects offline fallback and clears stale private data',async()=>{
  const p=page('members/members.js',{'../../services/trips':{get:async()=>({trip:{id:'t',role:'owner'},offline:true})}})
  p.data.members=[{displayName:'old'}];p.data.invite={token:'old'}
  await p.load()
  assert.equal(p.data.trip,null);assert.equal(p.data.members.length,0);assert.equal(p.data.invite,null)
  assert.match(p.data.error,/需要联网/)
})

test('invitation preview and acceptance discard hidden results and erase the old preview on failure',async()=>{
  let preview,accept,redirects=[]
  const p=page('invite/invite.js',{'../../services/members':{call:action=>new Promise((resolve,reject)=>{if(action==='invite.preview')preview={resolve,reject};else accept={resolve,reject}})}},
    {hideShareMenu(){},redirectTo:o=>redirects.push(o.url)})
  const invite={tripId:'trip',name:'邀请行程',sharing:{bills:false,packing:false,photos:false}}
  p.onLoad({token:'token'});const first=p.onShow();p.onHide();preview.resolve(invite);await first
  assert.equal(p.data.invite,null);assert.equal(redirects.length,0)
  const second=p.onShow();preview.resolve(invite);await second;assert.equal(p.data.invite.name,'邀请行程')
  const failure=p.join();accept.reject(new Error('身份未确认'));await failure
  assert.equal(p.data.invite,null);assert.equal(p.data.error,'身份未确认')
  const third=p.load();preview.resolve(invite);await third
  const joining=p.join();p.onHide();accept.resolve({tripId:'trip'});await joining
  assert.equal(redirects.length,0)
  const last=p.onShow();preview.resolve({...invite,joined:true});await last
  assert.equal(redirects[0],'/pages/cloud-trip/cloud-trip?id=trip')
})
test('private photo and memo refreshes clear loaded data before waiting for identity',async()=>{
  let rejectPhoto,rejectMemo
  const photo=page('photos/photos.js',{'../../services/trips':{get:()=>new Promise((_,reject)=>{rejectPhoto=reject})}}, {hideShareMenu(){}})
  photo.onLoad({id:'trip'})
  Object.assign(photo.data,{trip:{name:'私人行程'},items:[{url:'private-url'}]})
  const reading=photo.load();assert.equal(photo.data.trip,null);assert.equal(photo.data.items.length,0)
  rejectPhoto(new Error('身份未确认'));await reading;assert.equal(photo.data.items.length,0)
  const memo=page('reminder/reminder.js',{'../../services/reminders':{list:()=>new Promise((_,reject)=>{rejectMemo=reject})}})
  Object.assign(memo.data,{reminders:[{note:'旧备忘'}],plans:[{name:'旧行程'}],planNames:['旧行程'],editing:true,form:{note:'未提交草稿'}})
  const listing=memo.load();assert.equal(memo.data.reminders.length,0);assert.equal(memo.data.plans.length,0);assert.equal(memo.data.planNames[0],'不关联行程')
  rejectMemo(new Error('身份未确认'));await listing;assert.equal(memo.data.error,'身份未确认');assert.equal(memo.data.form.note,'未提交草稿')
})
test('real audio handles late duration, rapid taps, seeking, replay, background play and stale events',()=>{
  const instances=[];let observe,disconnected=false
  const p=page('spot/spot.js',{}, {createInnerAudioContext(){
    const handlers={},a={handlers,duration:0,currentTime:0,plays:0,pauses:0,seeks:[],play(){this.plays++},pause(){this.pauses++;handlers.Pause()},seek(v){this.seeks.push(v)},destroy(){this.destroyed=true}}
    for(const key of ['Play','Pause','Ended','Canplay','Error','TimeUpdate'])a['on'+key]=fn=>{handlers[key]=fn}
    instances.push(a);return a
  }})
  p.createIntersectionObserver=()=>({relativeToViewport(){return this},observe(selector,fn){assert.equal(selector,'.player');observe=fn},disconnect(){disconnected=true}})
  p.onLoad({id:'changdi'});p.onShow();p.onReady();const a=instances[0]
  assert.equal(p.data.demo,false);assert.match(a.src,/changdi.m4a$/)
  p.toggle();p.toggle();assert.equal(a.plays,1)
  a.handlers.Canplay();assert.equal(p.data.audioReady,false)
  p.onSeek({detail:{value:10}});assert.equal(a.seeks.length,0)
  a.duration=44.5;a.handlers.Play();assert.equal(p.data.audioReady,true)
  p.onSeek({detail:{value:10}});assert.equal(a.seeks[0],10)
  p.toggle();assert.equal(p.data.pstate,'paused')
  a.handlers.Ended();p.toggle();assert.equal(a.seeks[1],0)
  a.handlers.Ended();p.onSeek({detail:{value:20}});p.toggle()
  assert.equal(a.seeks.at(-1),20,'playing after seeking an ended track must keep the chosen position')
  a.handlers.Play();p.onDrag({detail:{value:25}})
  a.currentTime=22;a.handlers.TimeUpdate();assert.equal(p.data.pos,25,'drag preview must not jump during playback')
  p.onHide();a.handlers.Play();assert.equal(p.data.pstate,'paused');assert.equal(a.pauses,3)
  p.onShow();p.toggle();a.handlers.Play();a.currentTime=23;a.handlers.TimeUpdate()
  assert.equal(p.data.pos,23,'returning after an interrupted drag must resume progress updates')
  observe({intersectionRatio:0});assert.equal(p.data.miniPlayer,true);assert.equal(p.data.posText,'0:23')
  observe({intersectionRatio:1});assert.equal(p.data.miniPlayer,false)
  p.onDrag({detail:{value:30}});a.handlers.Error();assert.equal(p.data.audioError,true)
  p.toggle();a.handlers.Play();a.currentTime=24;a.handlers.TimeUpdate();assert.equal(p.data.pos,24,'a playback error must cancel an unfinished drag')
  p.retryAudio();assert.equal(a.destroyed,true);a.handlers.Error();assert.equal(p.data.audioError,false)
  const next=instances[1];p.onUnload();assert.equal(next.destroyed,true);next.handlers.Play();assert.equal(p.audio,null);assert.equal(disconnected,true)
})

test('guide lists each public guide card once, scrolls to topics and preserves position on return',()=>{
  const {SPOTS}=require('../../miniprogram/data/spot-data'),scrolls=[],opened=[],storage={}
  const p=page('explore/explore.js',{}, {getStorageSync:k=>storage[k],removeStorageSync:k=>{delete storage[k]},nextTick:fn=>fn(),pageScrollTo:o=>scrolls.push(o.selector),navigateTo:o=>opened.push(o.url)})
  p.onLoad();p.onShow()
  assert.equal(p.data.topics.length,2);assert.equal(scrolls.length,0)
  assert.equal(p.data.groups.flatMap(g=>g.spots).map(s=>s.id).join(','),[...SPOTS.map(s=>s.id),'chikan'].join(','))
  for(const [i,group] of p.data.groups.entries()){
    p.goTopic({currentTarget:{dataset:{i}}});assert.equal(scrolls.at(-1),'#grp-'+i)
    for(const s of group.spots){assert.equal(s.topic,i);p.openSpot({currentTarget:{dataset:{id:s.id}}});assert.equal(opened.at(-1),'/pages/spot/spot?id='+s.id)}
  }
  const count=scrolls.length;p.onShow();assert.equal(scrolls.length,count,'return must not reset scroll')
  storage.jm_topic=1;p.onShow();assert.equal(scrolls.at(-1),'#grp-1');assert.equal(storage.jm_topic,undefined)
  p.onShow();assert.equal(scrolls.length,count+1,'incoming topic scroll is consumed once')
})

test('Chikan guide card preserves sourced filming details and plays its packaged narration',()=>{
  let onPlay, played=false
  const audio={
    duration:46,
    onPlay(fn){onPlay=fn},
    onPause(){},onEnded(){},onCanplay(){},onError(){},onTimeUpdate(){},
    play(){played=true;onPlay()}
  }
  const p=page('spot/spot.js',{},{
    createInnerAudioContext:()=>audio,
    openLocation(){assert.fail('an unverified location must not open a map')}
  })
  p.onLoad({id:'chikan'})
  assert.equal(p.data.spot.name,'赤坎华侨古镇')
  assert.equal(p.data.spot.works[0].title,'一代宗师')
  assert.match(p.data.spot.works[0].filmingNote,/叶问家.*金楼.*白玫瑰理发厅/)
  assert.equal(p.data.spot.address,'开平市赤坎镇古镇大道18号')
  assert.deepEqual(p.data.spot.arrivalHints.map(({destination})=>destination),[
    '赤坎华侨古镇南门停车场','赤坎华侨古镇北门停车场'
  ])
  assert.ok(p.data.sources.some(source=>source.status==='verified' && source.url.includes('post_3589517')))
  assert.equal(p.data.demo,false)
  assert.equal(audio.src,'/pages/spot/audio/chikan.m4a')
  assert.equal(p.onShareAppMessage().path,'/pages/spot/spot?id=chikan')
  assert.match(p.onShareAppMessage().title,/粤语讲解/)
  p.toggle()
  assert.ok(played)
  assert.equal(p.data.pstate,'playing')
  p.goNav()
})

test('narrated spot details have local transcripts, distinct sources, nearby food or traffic and safe navigation',()=>{
  const {GUIDE_SPOTS}=require('../../miniprogram/data/guide-spots')
  const {SPOTS}=require('../../miniprogram/data/spot-data'),{POIS}=require('../../miniprogram/data/poi-knowledge')
  const copied=[],maps=[],redirects=[],toasts=[]
  for(const s of SPOTS){
    const p=page('spot/spot.js',{'./narration-assets.js':{}},{setClipboardData:o=>copied.push(o.data),openLocation:o=>maps.push(o),redirectTo:o=>redirects.push(o.url),showToast:o=>toasts.push(o.title)})
    p.onLoad({id:s.id});assert.equal(p.data.spot.id,s.id);assert.equal(p.data.srcOpen,false)
    p.copyTranscript();assert.equal(copied.at(-1),s.narration.transcript)
    p.toggleSources();assert.equal(p.data.srcOpen,true)
    assert.equal(new Set(p.data.sources.map(x=>x.url||x.label)).size,p.data.sourceCount)
    for(const source of p.data.sources){p.copySource({currentTarget:{dataset:source}});assert.equal(copied.at(-1),source.url)}
    const count=copied.length
    p.copySource({currentTarget:{dataset:{url:'https://example.com/pending',status:'pending'}}})
    p.copySource({currentTarget:{dataset:{url:'',status:'verified'}}})
    assert.equal(copied.length,count);assert.equal(toasts.at(-1),'来源待核,暂无链接')
    p.goNav();assert.equal(maps.length,0,'demo coordinates must never open maps')
    assert.ok(p.data.nearby.length>0&&p.data.nearby.length<=3)
    const local=POIS.filter(x=>x.district===s.district)
    if(local.length){
      assert.equal(p.data.nearbyTitle,'周边顺路');assert.ok(p.data.nearby.every(x=>x.district===s.district))
      if(local.some(x=>x.cat==='food'))assert.ok(p.data.nearby.some(x=>x.cat==='food'),'include food when available')
      if(local.some(x=>x.cat==='spot'))assert.ok(p.data.nearby.some(x=>x.cat==='spot'))
    }else{assert.equal(p.data.nearbyTitle,'交通和联游提示');assert.ok(p.data.nearby.every(x=>x.cat==='traffic'))}
    assert.equal(p.data.siblings.map(x=>x.id).join(','),GUIDE_SPOTS.filter(x=>x.topic===s.topic&&x.id!==s.id).map(x=>x.id).join(','))
    for(const sibling of p.data.siblings){p.openSibling({currentTarget:{dataset:{id:sibling.id}}});assert.equal(redirects.at(-1),'/pages/spot/spot?id='+sibling.id)}
  }
})

test('nearby questions fill the assistant without sending and remain available when its model is unavailable',async()=>{
  const storage={},calls=[];let target
  const wx={setStorageSync:(k,v)=>{storage[k]=v},getStorageSync:k=>storage[k],removeStorageSync:k=>{delete storage[k]},switchTab:o=>{target=o.url}}
  const spot=page('spot/spot.js',{'./narration-assets.js':{}},wx)
  spot.onLoad({id:'changdi'});const name=spot.data.nearby[0].name
  spot.askAI({currentTarget:{dataset:{n:name}}});assert.equal(target,'/pages/ai/ai')
  const ai=assistant({call:async(action,data)=>{calls.push({action,data});if(action==='send')throw Object.assign(new Error('暂时无法回答'),{code:'AI_UNAVAILABLE'});return{version:0,messages:[],modelAvailable:false}}},wx)
  await ai.onShow();assert.equal(ai.data.input,'帮我介绍一下'+name);assert.equal(calls.length,1);assert.equal(calls[0].action,'history');assert.equal(storage.jm_ask,undefined)
  await ai.send();assert.equal(calls.at(-1).action,'send');assert.equal(ai.data.input,'帮我介绍一下'+name)
  assert.match(ai.data.operationError,/暂时无法回答/)
})

test('trip stops, assistant links and blind-box results all open the same six public spot pages',()=>{
  const {SPOTS}=require('../../miniprogram/data/spot-data'),paths=[]
  const wx={navigateTo:o=>paths.push(o.url)}
  const trip=page('cloud-trip/cloud-trip.js',{},wx),ai=assistant({},wx),box=page('blindbox/blindbox.js',{},wx)
  for(const spot of SPOTS){
    const event={currentTarget:{dataset:{id:spot.id}}}
    trip.openSpot(event);ai.openSpot(event);box.setData({result:{kind:'jm',id:spot.id}});box.goListen()
    assert.ok(paths.slice(-3).every(url=>url==='/pages/spot/spot?id='+spot.id))
    const detail=page('spot/spot.js',{'./narration-assets.js':{}})
    detail.onLoad({id:spot.id});assert.equal(detail.data.spot.name,spot.name)
  }
  const count=paths.length,event={currentTarget:{dataset:{id:'unknown'}}}
  trip.openSpot(event);ai.openSpot(event);box.setData({result:{kind:'far'}});box.goListen();assert.equal(paths.length,count)
})

test('home selects nearest future trips across every page and clears stale data on failure',async()=>{
  const future=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10)
  const calls=[];let failure=false
  const t=(id,n)=>({id,name:id,startDate:future(n),days:[{}]})
  const p=page('home/home.js',{
    '../../services/trips':{list:async(scope,cursor)=>{calls.push(cursor);if(failure)throw new Error('offline');return cursor?{items:[t('nearest',1),t('second',2)],nextCursor:null}:{items:[t('third',3),t('later',20),t('past',-2)],nextCursor:'page2'}}},
    '../../services/legacy':{list:()=>[]}
  })
  await p.refresh();assert.equal(calls.length,2);assert.equal(p.data.trips.map(t=>t.id).join(','),'nearest,second,third')
  failure=true;await p.refresh();assert.equal(p.data.trips.length,0);assert.equal(p.data.error,'offline')
})

test('far blindbox routes only to a prefilled manual trip and final draws do not repeat',()=>{
  let url='',callback,cleared=0
  const p=page('blindbox/blindbox.js',{}, {navigateTo:o=>{url=o.url},vibrateShort(){},setStorageSync(){},switchTab(){throw new Error('far city must not call AI')}},
    {setInterval:fn=>{callback=fn;return 1},clearInterval:()=>cleared++})
  p.data.type='far';p.data.result={name:'景德镇',kind:'far'}
  p.aiArrange();p.customPlan();assert.equal(url,'/pages/create/create?city='+encodeURIComponent('景德镇'))
  p.open();for(let i=0;i<8;i++)callback()
  assert.notEqual(p.data.result.name,'景德镇');assert.equal(p.data.rolling,false)
  p.open();p.onHide();assert.equal(p.data.rolling,false);assert.equal(p.data.result,null);assert.equal(cleared,2)
  const create=page('create/create.js',{})
  create.onLoad({city:'景德镇'});assert.equal(create.data.city,'景德镇')
})

test('each quiz question can be skipped without inventing answers',()=>{
  const values={}
  const p=page('quiz/quiz.js',{}, {setStorageSync:(k,v)=>{values[k]=v}})
  for(let i=0;i<p.data.steps.length;i++)p.skip()
  assert.equal(values.quiz_answers.who,'');assert.equal(Object.keys(values.quiz_answers.expect).length,0)
  assert.equal(values.quiz_answers.care.length,0);assert.equal(values.taste_done,true)
})

test('personal data clearing requires confirmation and offers retry without silently claiming success',async()=>{
  let confirmation,calls=0,relaunched=''
  const p=page('profile/profile.js',{'../../services/user':{clear:async()=>{calls++;if(calls===1)throw new Error('offline')}}},
    {showModal:o=>{confirmation=o},reLaunch:o=>{relaunched=o.url}})
  p.clearData();assert.equal(calls,0);confirmation.success({confirm:false});assert.equal(calls,0)
  confirmation.success({confirm:true});await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1);assert.match(p.data.clearError,/offline/);assert.equal(relaunched,'')
  await p.resumeClear();assert.equal(relaunched,'/pages/profile/profile?cleared=1')
})

for(const file of ['cloud-trip/cloud-trip.js','entries/entries.js','members/members.js']) {
  test(file+' ignores reads completed after hiding and superseded refreshes',async()=>{
    const waiting=[]
    const trip=name=>({id:'t',name,role:'viewer',days:[],sharing:{bills:true,packing:true,photos:false}})
    const p=page(file,{
      '../../services/trips':{get:()=>new Promise((resolve,reject)=>waiting.push({resolve,reject}))},
      '../../services/entries':{list:async()=>({items:[],summary:{}})},
      '../../services/members':{call:async()=>({members:[]})}
    })
    p.tripId='t';p.data.trip=trip('before')
    const hidden=p.load();p.onHide()
    waiting.shift().resolve({trip:trip('late private content'),offline:false})
    await hidden
    assert.equal(p.data.trip,null)
    p.onShow();const older=waiting.shift()
    const latest=p.load();waiting.shift().resolve({trip:trip('latest'),offline:false})
    await latest
    older.resolve({trip:trip('stale'),offline:false})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(p.data.trip.name,'latest')
    const failure=p.load();p.onHide();p.onShow()
    const failed=waiting.shift(),current=waiting.shift()
    current.resolve({trip:trip('current'),offline:false})
    await new Promise(resolve=>setImmediate(resolve))
    failed.reject(new Error('old failure'));await failure
    assert.equal(p.data.error,'');assert.equal(p.data.trip.name,'current')
  })
}

test('memo save retains failed form and retries the same payload without claiming notification delivery',async()=>{
  const calls=[],toasts=[]
  const service=require('../../miniprogram/services/reminders')
  const p=page('reminder/reminder.js',{
    '../../services/reminders':{...service,write:async(op,data,id)=>{calls.push({op,data,id});if(calls.length===1)throw Object.assign(new Error('offline'),{uncertain:true})}},
    '../../services/request':{newRequestId:()=> 'memo-stable-request'}
  },{showToast:o=>toasts.push(o.title)})
  p.load=async()=>{};p.data.editing=true;p.data.form={tripId:'',note:'原备忘',date:'2050-01-01',time:'08:30'}
  await p.saveForm()
  assert.ok(p.pending);assert.equal(p.data.editing,true);assert.equal(p.data.form.note,'原备忘');assert.equal(toasts.length,0)
  p.data.form.note='后来输入'
  await p.saveForm()
  assert.equal(calls[1].id,calls[0].id);assert.equal(calls[1].data.note,'原备忘')
  assert.equal(p.data.editing,false);assert.equal(p.data.form,null);assert.equal(toasts[0],'已保存到云端')
})
test('memo page uses all owned cloud trip pages, no demo data, and drops hidden responses',async()=>{
  let reject=false,release
  const p=page('reminder/reminder.js',{
    '../../services/reminders':{list:async()=>{if(reject)throw new Error('offline');return[{id:'r',tripId:'second',note:'打包',scheduledAt:0,status:'memo'}]},beijing:()=> '2026-11-17 08:30'},
    '../../services/trips':{list:async(scope,cursor)=>{assert.equal(scope,'owned');return cursor?{items:[{id:'second',name:'第二条'}]}:{items:[{id:'first',name:'第一条'}],nextCursor:'next'}}}
  })
  p.initialTripId='second';await p.load();p.startAdd()
  assert.equal(p.data.plans.length,2);assert.equal(p.data.form.tripId,'second');assert.equal(p.data.reminders[0].plan,'第二条')
  assert.equal(p.data.reminders[0].statusLabel,'未开启微信通知')
  reject=true;await p.load();assert.equal(p.data.reminders.length,0);assert.equal(p.data.error,'offline')
  const late=page('reminder/reminder.js',{'../../services/reminders':{list:()=>new Promise(resolve=>{release=resolve})}})
  const pending=late.load();late.onHide();release([{id:'private'}]);await pending
  assert.equal(late.data.reminders.length,0)
})

test('shared trip list clears on hide and refreshes even while an old request is pending',async()=>{
  const waiting=[]
  const p=page('trips/trips.js',{'../../services/trips':{list:()=>new Promise(resolve=>waiting.push(resolve))}})
  p.data.scope='shared';p.data.items=[{id:'old'}]
  const first=p.load();p.onHide()
  assert.equal(p.data.items.length,0);assert.equal(p.data.loading,false)
  p.onShow();assert.equal(waiting.length,2)
  waiting[1]({items:[{id:'fresh'}],nextCursor:null})
  await new Promise(resolve=>setImmediate(resolve))
  waiting[0]({items:[{id:'stale'}],nextCursor:null});await first
  assert.equal(p.data.items[0].id,'fresh')
  p.onHide();assert.equal(p.data.items.length,0)
})

test('all six scene codes open the right narrated spot and ignore casing, whitespace and extra parameters',()=>{
  const {SPOTS}=require('../../miniprogram/data/spot-data')
  for(const spot of SPOTS){
    const raw=' '+spot.sceneCode.toLowerCase()+' &ch=qr'
    for(const scene of [spot.sceneCode,raw,encodeURIComponent(raw),encodeURIComponent(encodeURIComponent(raw)),encodeURIComponent(' '+spot.sceneCode+' ')+'&ignored=%broken']){
      let back=''
      const p=page('spot/spot.js',{}, {switchTab:o=>{back=o.url}})
      p.initAudio=src=>{p.source=src}
      p.onLoad({scene})
      assert.equal(p.data.notFound,false,scene);assert.equal(p.data.spot.id,spot.id,scene)
      assert.match(p.source,new RegExp('/'+spot.id+'\\.m4a$'))
      assert.equal(p.onShareAppMessage().path,'/pages/spot/spot?id='+spot.id)
      p.backToList();assert.equal(back,'/pages/explore/explore')
    }
  }
  for(const scene of ['invalid','%E0%A4%A','CDwrong','../CD']){
    const p=page('spot/spot.js',{})
    p.onLoad({scene});assert.equal(p.data.notFound,true);assert.equal(p.data.spot,null)
  }
})

function assistant(services={},wxOverrides={}){
  let seq=0
  const p=page('ai/ai.js',{
    '../../services/chat':{mockOn:()=>false,call:async()=>({version:0,messages:[],modelAvailable:true}),question:(message,version,tripId,hasDraft,draftMessageId,editScope)=>({message,version,...(tripId?{tripId}:{}),...(draftMessageId?{draftMessageId}:{}),editScope}),...services},
    '../../services/trips':{list:async()=>({items:[]}),get:async id=>({trip:{id,name:'已有行程',role:'owner',version:2,days:[{date:'2026-11-18',items:[]},{date:'2026-11-19',items:[]}]}})},
    '../../services/request':{newRequestId:()=> 'chat-request-'+(++seq),isClearing:()=>false,isStale:()=>false}
  },{getStorageSync(){return ''},setStorageSync(){},removeStorageSync(){},navigateTo(){},...wxOverrides})
  p.hidden=false
  return p
}

test('assistant keyboard uses the original viewport once, hides navigation, and restores on hide',()=>{
  let viewport=780
  const tabs={setData(value){Object.assign(this,value)}}
  const p=assistant({}, {getWindowInfo:()=>({windowHeight:viewport})})
  p.getTabBar=()=>tabs
  p.onLoad()
  assert.equal(p.data.viewportHeight,780)
  p.inputFocus()
  viewport=460
  p.keyboardHeightChange({detail:{height:320}})
  assert.equal(p.data.viewportHeight,780,'already resized window must not cause double keyboard subtraction')
  assert.equal(p.data.keyboardHeight,320)
  assert.equal(tabs.keyboardOpen,true)
  p.keyboardHeightChange({detail:{height:0}})
  assert.equal(p.data.keyboardHeight,0)
  assert.equal(tabs.keyboardOpen,false)
  p.keyboardHeightChange({detail:{height:300}})
  p.onHide()
  assert.equal(p.data.keyboardHeight,0)
  assert.equal(tabs.keyboardOpen,false)
  p.keyboardHeightChange({detail:{height:200}})
  assert.equal(p.data.keyboardHeight,0,'hidden page ignores late keyboard events')
})

test('assistant restores changed viewport after keyboard closes and ignores late measurement on hide',()=>{
  let viewport=780,measure
  const p=assistant({}, {getWindowInfo:()=>({windowHeight:viewport}),nextTick:fn=>{measure=fn}})
  p.onLoad();p.inputFocus()
  p.keyboardHeightChange({detail:{height:320}})
  viewport=460;p.onResize()
  assert.equal(p.data.viewportHeight,780)
  p.keyboardHeightChange({detail:{height:0}})
  viewport=650;measure()
  assert.equal(p.data.viewportHeight,650)
  p.inputFocus();p.keyboardHeightChange({detail:{height:300}});p.onResize()
  p.keyboardHeightChange({detail:{height:0}});p.onHide()
  viewport=900;measure()
  assert.equal(p.data.viewportHeight,650)
})

test('assistant summary shows all regions, daily constraints and inherited date and transport',()=>{
  const p=assistant()
  p.apply({version:2,messages:[],modelAvailable:true,planning:{status:'ready',summaryId:'s',inherited:['startDate','transport'],conditions:{span:2,region:'江门全市',regions:['蓬江区','新会区'],dayRegions:[{day:1,region:'蓬江区'},{day:2,region:'新会区'}],startDate:'2026-12-02',transport:'drive'}}})
  const lines=p.data.plan.lines.join('\n')
  assert.match(lines,/蓬江区、新会区/)
  assert.match(lines,/第1天：蓬江区.*第2天：新会区/)
  assert.match(lines,/2026-12-02（沿用）/)
  assert.match(lines,/自驾（沿用）/)
})
test('assistant clears loaded history before reading and preserves a new question on startup network failure',async()=>{
  let reject,stale=false
  const p=page('ai/ai.js',{
    '../../services/chat':{call:()=>new Promise((_,r)=>{reject=r})},
    '../../services/trips':{list:async()=>{throw new Error('offline')}},
    '../../services/request':{isClearing:()=>false,isStale:()=>stale}
  })
  Object.assign(p.data,{msgs:[{text:'旧对话'}],myTrips:[{name:'旧行程'}],target:{name:'旧关联'},ready:true,input:'刚输入的问题'})
  const loading=p.load();assert.equal(p.data.msgs.length,0);assert.equal(p.data.myTrips.length,0);assert.equal(p.data.target,null)
  stale=true;reject(Object.assign(new Error('offline'),{code:'NETWORK_ERROR'}));await loading
  assert.equal(p.data.input,'刚输入的问题');assert.equal(p.data.msgs.length,0);assert.equal(p.data.target,null)
})
test('returning to a busy assistant during account clearing immediately removes private conversation state',async()=>{
  let blocked=false,rejectSend
  const error=code=>Object.assign(new Error(code),{code})
  const p=page('ai/ai.js',{
    '../../services/request':{newRequestId:()=> 'pending-question',isClearing:()=>blocked,isStale:()=>false,error},
    '../../services/chat':{question:message=>({message}),call:action=>action==='send'?new Promise((_,r)=>{rejectSend=r}):Promise.reject(error('DATA_CLEARING'))},
    '../../services/trips':{list:async()=>{throw error('DATA_CLEARING')}}
  },{getStorageSync(){}})
  Object.assign(p.data,{ready:true,msgs:[{text:'旧对话'}],input:'私人问题',myTrips:[{name:'私人行程'}],dates:{old:'2026-11-17'}})
  const sending=p.send();p.onHide();blocked=true;await p.onShow()
  assert.equal(p.data.input,'');assert.equal(p.data.msgs.length,0);assert.equal(p.data.myTrips.length,0);assert.equal(p.pending,null)
  assert.equal(Object.keys(p.data.dates).length,0);assert.equal(p.data.error,'DATA_CLEARING')
  rejectSend(error('DATA_CLEARING'));await sending
  assert.equal(p.data.msgs.length,0);assert.equal(p.failed,null);assert.equal(p.data.busy,false)
})
test('assistant quick and cross-page questions only prefill; history failure still permits new chat',async()=>{
  const calls=[],values=new Map([['jm_ask','介绍长堤']])
  const p=assistant({call:async action=>{calls.push(action);if(action==='history')throw new Error('offline');return{version:1,messages:[],modelAvailable:false}}},
    {getStorageSync:k=>values.get(k),removeStorageSync:k=>values.delete(k)})
  p.onLoad();assert.equal(p.data.showNotice,true)
  await p.onShow()
  assert.equal(p.data.input,'介绍长堤');assert.equal(values.has('jm_ask'),false)
  p.tapQuick({currentTarget:{dataset:{q:'江门一日游'}}})
  assert.equal(p.data.input,'江门一日游');assert.deepEqual(calls,['history'])
  assert.match(p.data.error,/历史暂时无法加载/)
  await p.newChat();assert.deepEqual(calls,['history','reset']);assert.equal(p.data.ready,true)
  assert.equal(p.data.msgs.length,0);assert.equal(p.data.modelAvailable,false)
})
test('assistant lost send response freezes original question; retry confirms it without duplicate input or new request',async()=>{
  const calls=[]
  const p=assistant({call:async(action,data,id)=>{calls.push({action,data,id});if(calls.length===1)throw Object.assign(new Error('lost'),{uncertain:true});return{version:1,messages:[{id:'answer',role:'assistant',text:'回答'}],modelAvailable:true}}})
  Object.assign(p.data,{ready:true,input:'原问题',version:0})
  await p.send();assert.equal(p.data.input,'原问题');assert.equal(p.data.pending,true)
  p.onInput({detail:{value:'改掉请求'}});assert.equal(p.data.input,'原问题')
  await p.retry();assert.equal(calls[0].id,calls[1].id);assert.equal(calls[1].data.message,'原问题')
  assert.equal(p.data.input,'');assert.equal(p.data.version,1);assert.equal(p.data.pending,false)
})

test('assistant selects the clicked draft, keeps it through a lost response, and clears it after success or cancellation',async()=>{
  const calls=[],card={id:'a'.repeat(64),draft:{title:'较早草稿',days:[]}}
  const p=assistant({call:async(action,data,id)=>{
    calls.push({action,data,id})
    if(calls.length===1)throw Object.assign(new Error('lost'),{uncertain:true})
    return{version:2,messages:[card,{id:'b'.repeat(64),role:'assistant',draft:{title:'新草稿',days:[]}}],modelAvailable:true}
  }})
  Object.assign(p.data,{ready:true,version:1,msgs:[card,{id:'later',text:'后来聊了其他内容'}]})
  const event={currentTarget:{dataset:{id:card.id}}}
  p.adjustDraft(event);assert.equal(p.data.draftContext.id,card.id);assert.equal(calls.length,0)
  await p.send();assert.equal(calls[0].data.draftMessageId,card.id);assert.equal(p.data.draftContext.id,card.id)
  await p.retry();assert.equal(calls[1].id,calls[0].id);assert.equal(calls[1].data.draftMessageId,card.id);assert.equal(p.data.draftContext,null)
  p.adjustDraft(event);p.clearTarget();assert.equal(p.data.draftContext,null)
  p.adjustDraft(event);await p.newChat();assert.equal(p.data.draftContext,null)
})

test('history conflicts refresh the selected trip without silently changing an adjustment into a new plan',async()=>{
  const calls=[],tripId='c'.repeat(64),card={id:'a'.repeat(64),draft:{title:'修改第二天',target:{id:tripId,name:'现有行程'},days:[]}}
  const p=assistant({call:async(action,data)=>{
    calls.push({action,data})
    if(action==='send'&&calls.filter(row=>row.action==='send').length===1)throw Object.assign(new Error('对话已更新'),{code:'AI_HISTORY_CHANGED'})
    return{version:2,messages:[card],modelAvailable:true}
  }})
  Object.assign(p.data,{ready:true,version:1,msgs:[card]})
  await p.adjustDraft({currentTarget:{dataset:{id:card.id}}})
  p.chooseEditDay({detail:{value:'2'}})
  await p.send();assert.equal(p.targetId,tripId);assert.equal(p.data.target.id,tripId);assert.equal(p.data.draftContext.id,card.id)
  assert.equal(p.data.version,2);assert.match(p.data.input,/修改第二天/)
  await p.send();assert.equal(calls.at(-1).data.tripId,tripId);assert.equal(calls.at(-1).data.draftMessageId,card.id)
  assert.deepEqual({...calls.at(-1).data.editScope},{baseVersion:2,day:2})
})
test('assistant draft save requires selected date and confirmation; failed save retries save, stays in conversation',async()=>{
  let modal,navigated=false
  const calls=[],card={id:'a'.repeat(64),role:'assistant',draft:{title:'江门一日',target:null,days:[{day:1,items:[]}]}}
  const p=assistant({call:async(action,data,id)=>{calls.push({action,data,id});if(calls.length===1)throw Object.assign(new Error('lost'),{uncertain:true});return{trip:{id:'b'.repeat(64)},history:{version:1,messages:[{...card,savedTripId:'b'.repeat(64),saveDate:'2026-11-18'}],modelAvailable:true}}}},
    {showModal:options=>{modal=options},navigateTo:()=>{navigated=true}})
  p.data.msgs=[card]
  const event={currentTarget:{dataset:{id:card.id}}}
  p.saveDraft(event);assert.match(p.data.operationError,/选择出发日期/);assert.equal(calls.length,0)
  p.dateChange({...event,detail:{value:'2026-11-18'}});p.saveDraft(event)
  assert.equal(calls.length,0);modal.success({confirm:false});assert.equal(calls.length,0)
  p.saveDraft(event);modal.success({confirm:true});await new Promise(resolve=>setImmediate(resolve))
  assert.equal(p.pending.action,'save');assert.equal(p.data.dates[card.id],'2026-11-18')
  p.dateChange({...event,detail:{value:'2026-11-19'}});await p.retry()
  assert.equal(calls[1].data.startDate,'2026-11-18');assert.equal(calls[0].id,calls[1].id)
  assert.equal(p.data.msgs[0].savedTripId,'b'.repeat(64));assert.equal(navigated,false)
  p.adjustDraft(event);assert.equal(p.targetId,'b'.repeat(64))
})
test('assistant stale apply never overwrites a newer trip; retry prepares a fresh adjustment request',async()=>{
  let modal
  const target={id:'c'.repeat(64),name:'已有行程'},card={id:'a'.repeat(64),draft:{title:'修改第二天',target,scope:{baseVersion:1,day:2},days:[{day:2,items:[]}]}}
  const calls=[]
  const p=assistant({call:async(action,data)=>{
    calls.push({action,data})
    if(action==='save')throw Object.assign(new Error('路线已更新'),{code:'CONFLICT'})
    return {version:1,messages:[card],modelAvailable:true}
  }}, {showModal:o=>{modal=o}})
  p.data.msgs=[card]
  p.saveDraft({currentTarget:{dataset:{id:card.id}}});assert.match(modal.content,/第 2 天/)
  modal.success({confirm:true});await new Promise(resolve=>setImmediate(resolve))
  assert.equal(p.data.stale[card.id],true);assert.equal(p.pending,null)
  await p.retry();assert.deepEqual(calls.map(call=>call.action),['save','history']);assert.equal(p.targetId,target.id);assert.match(p.data.input,/调整/)
  assert.equal(p.data.editDay,-1)
})
test('assistant discards hidden history and model results; return restores history and conversation scroll',async()=>{
  let release
  const p=assistant({call:async()=>new Promise(resolve=>{release=resolve})})
  const first=p.load();p.onHide();release({version:1,messages:[{id:'hidden'}],modelAvailable:true});await first
  assert.equal(p.data.msgs.length,0)
  p.hidden=false;Object.assign(p.data,{chatOpen:true,ready:true,input:'问题'})
  const sending=p.send();p.onScroll({detail:{scrollTop:432}});p.onHide()
  release({version:1,messages:[{id:'answer'}],modelAvailable:true});await sending
  assert.equal(p.data.msgs.length,0);assert.equal(p.data.input,'');assert.equal(p.pending,null)
  const showing=p.onShow();release({version:1,messages:[{id:'answer'}],modelAvailable:true});await showing
  assert.equal(p.data.msgs[0].id,'answer');assert.equal(p.data.scrollTop,432);assert.equal(p.data.scrollInto,'chat-bottom')
})
test('assistant clear history needs confirmation, preserves saved trips and sends no delete action',async()=>{
  let modal
  const calls=[],p=assistant({call:async action=>{calls.push(action);return{version:2,messages:[],modelAvailable:true}}},{showModal:o=>{modal=o}})
  p.data.msgs=[{id:'old',savedTripId:'trip'}]
  p.clearHistory();assert.equal(calls.length,0);modal.success({confirm:false});assert.equal(calls.length,0)
  p.clearHistory();modal.success({confirm:true});await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls,['reset']);assert.equal(p.data.msgs.length,0)
})
test('only an online owner can pass a trip to the assistant, without changing the original route',()=>{
  const values=new Map(),routes=[]
  const p=page('cloud-trip/cloud-trip.js',{}, {setStorageSync:(k,v)=>values.set(k,v),switchTab:r=>routes.push(r.url)})
  p.tripId='c'.repeat(64);p.data.trip={role:'viewer'};p.adjustWithAI();assert.equal(routes.length,0)
  p.data.trip.role='owner';p.data.offline=true;p.adjustWithAI();assert.equal(routes.length,0)
  p.data.offline=false;p.adjustWithAI();assert.equal(values.get('jm_adjust_trip'),p.tripId);assert.equal(routes[0],'/pages/ai/ai')
})
test('assistant restores adjustment context, but a failed target read cannot silently become a new itinerary',async()=>{
  const target={id:'c'.repeat(64),name:'旧名称'},calls=[],card={id:'answer',role:'assistant',draft:{target}}
  const p=assistant({call:async action=>{calls.push(action);return{version:1,messages:[card],modelAvailable:true}}})
  p.onLoad();p.data.showNotice=false
  await p.onShow();assert.equal(p.targetId,target.id);assert.equal(p.data.target.name,'已有行程')
  // The current route must be read through the owner-only API again after restoring.
  const broken=page('ai/ai.js',{
    '../../services/chat':{mockOn:()=>false,call:async action=>{calls.push(action);return{version:1,messages:[card],modelAvailable:true}}},
    '../../services/trips':{get:async()=>{throw new Error('行程已删除')},list:async()=>({items:[]})}
  },{getStorageSync(){return ''}})
  broken.onLoad();broken.data.showNotice=false;await broken.onShow()
  assert.equal(broken.targetId,target.id);assert.equal(broken.data.target,null);assert.match(broken.data.targetError,/已删除/)
  broken.data.input='第二天改去开平';await broken.send()
  assert.match(broken.data.operationError,/尚未读取成功/);assert.equal(calls.filter(a=>a==='send').length,0)
  broken.clearTarget();assert.equal(broken.targetId,'');assert.equal(broken.data.targetError,'')
})
test('assistant only copies verified source URLs and gates sending on disclosure and input length',async()=>{
  const copies=[],calls=[],p=assistant({call:async action=>{calls.push(action);return{version:1,messages:[],modelAvailable:true}}},{setClipboardData:r=>copies.push(r.data)})
  p.data.msgs=[{id:'answer',sources:[{status:'pending',url:'https://pending.example'},{status:'verified',url:'https://known.example'}]}]
  const event=index=>({currentTarget:{dataset:{id:'answer',index}}})
  p.copySource(event(0));p.copySource(event(1));assert.deepEqual(copies,['https://known.example'])
  Object.assign(p.data,{ready:true,input:'正常问题',showNotice:true})
  await p.send();assert.equal(calls.length,0)
  p.closeNotice();p.data.input='字'.repeat(1001);await p.send();assert.equal(calls.length,0);assert.equal(p.data.input.length,1001)
  p.data.input='字'.repeat(1000);await p.send();assert.deepEqual(calls,['send'])
})
function album(services={},wxOverrides={}){
  const p=page('photos/photos.js',{
    '../../services/photos':{call:async()=>({items:[]}),cleanup:async()=>({pending:false}),...services},
    '../../services/trips':{get:async()=>({trip:{id:'t',name:'行程',role:'owner',sharing:{photos:false}},offline:false})}
  },{hideShareMenu(){},...wxOverrides})
  p.onLoad({id:'t'});p.hidden=false
  return p
}
test('photo page discards hidden URLs and late reads; failed physical cleanup still permits album viewing',async()=>{
  let release
  const p=album({call:async()=>new Promise(r=>{release=r})})
  const loading=p.load();await new Promise(r=>setImmediate(r));p.onHide()
  release({items:[{id:'private',url:'https://private.example'}]});await loading
  assert.equal(p.data.items.length,0);assert.equal(p.data.trip,null)
  const visible=album({call:async()=>({items:[{id:'photo',url:'url'}]}),cleanup:async()=>{throw new Error('storage offline')}})
  await visible.load();assert.equal(visible.data.items.length,1);assert.equal(visible.data.cleanupPending,true)
})
test('photo upload failure retains that file for individual retry and never claims it was saved',async()=>{
  let attempts=0
  const p=album({upload:async(item,id,progress)=>{attempts++;progress(45,'上传中');if(attempts===1)throw new Error('network');progress(100,'已保存')}})
  await p.load()
  p.queue=[{key:'one',path:'local',status:'等待上传',progress:0,error:''}]
  await p.runQueue();assert.equal(p.queue[0].status,'上传未完成');assert.equal(p.queue[0].progress,45);assert.match(p.data.uploads[0].error,/network/)
  await p.retry({currentTarget:{dataset:{key:'one'}}});assert.equal(p.queue.length,0);assert.equal(p.data.uploads.length,0);assert.equal(attempts,2)
})
test('leaving the album cancels each unconfirmed upload and preview rechecks current permission',async()=>{
  const cancelled=[],previewed=[]
  const p=album({cancel:async item=>cancelled.push(item.key),call:async()=>{throw new Error('权限已撤销')}},{previewImage:r=>previewed.push(r)})
  p.queue=[{key:'pending',photoId:'p',status:'正在校验图片'},{key:'saved',photoId:'s',status:'已保存'}]
  p.data.items=[{id:'p',url:'old-url'}];p.onHide();await new Promise(r=>setImmediate(r))
  assert.deepEqual(cancelled,['pending']);assert.equal(p.data.items.length,0)
  p.hidden=false;p.data.trip={role:'viewer'};await p.preview({currentTarget:{dataset:{id:'p'}}})
  assert.equal(previewed.length,0);assert.equal(p.data.items.length,0)
})
test('photo removal requires confirmation; photo entry rejects viewers without sharing and offline owners',async()=>{
  const calls=[];let modal
  const p=album({call:async(action)=>{calls.push(action);return{items:[],cleanupPending:false}}},{showModal:o=>{modal=o}})
  await p.load();calls.length=0
  p.remove({currentTarget:{dataset:{id:'photo'}}});assert.equal(calls.length,0);modal.success({confirm:false});assert.equal(calls.length,0)
  await modal.success({confirm:true});assert.equal(calls[0],'delete')
  const routes=[],trip=page('cloud-trip/cloud-trip.js',{}, {navigateTo:r=>routes.push(r.url)})
  trip.tripId='t';trip.data.trip={role:'viewer',sharing:{photos:false}};trip.openPhotos();assert.equal(routes.length,0)
  trip.data.trip.sharing.photos=true;trip.openPhotos();assert.equal(routes.length,1)
  trip.data.trip.role='owner';trip.data.offline=true;trip.openPhotos();assert.equal(routes.length,1)
})

test('assistant plan confirmation on changed history or summary only focuses latest summary on retry and keeps uncertain request id',async()=>{
  const calls=[]
  const ready=(summaryId,transport)=>({status:'ready',summaryId,conditions:{span:1,region:'蓬江区',startDate:null,transport,preferences:{interests:[]}},missing:[],issues:[]})
  let mode='history-changed',version=1,current=ready('old-summary','drive')
  const p=assistant({call:async(action,data,id)=>{
    calls.push({action,data,id})
    if(action==='plan'){
      if(mode==='history-changed'){mode='ok';version=2;current=ready('new-summary','transit');throw Object.assign(new Error('对话已在其他会话更新，已保留输入，请重新发送'),{code:'AI_HISTORY_CHANGED'})}
      if(mode==='summary-changed'){mode='ok';version=3;current=ready('third-summary','walk');throw Object.assign(new Error('需求摘要已变化，请重新确认后再生成'),{code:'AI_PLAN_SUMMARY_CHANGED'})}
      if(mode==='uncertain'){mode='ok';throw Object.assign(new Error('网络连接失败，请稍后重试'),{code:'NETWORK_ERROR',uncertain:true})}
      return{version:version+1,messages:[{id:'draft-1',role:'assistant',text:'草稿',draft:{title:'蓬江一日',span:1,days:[]}}],modelAvailable:true,planning:{...current,status:'generated',draftMessageId:'draft-1'}}
    }
    return{version,messages:[],modelAvailable:true,planning:current}
  }})
  p.setData({chatOpen:true})
  await p.load()
  await p.confirmPlan()
  assert.match(p.data.operationError,/条件已在其他会话更新/)
  assert.doesNotMatch(p.data.operationError,/已保留输入/)
  assert.equal(p.data.plan.summaryId,'new-summary')
  assert.equal(p.data.scrollInto,'plan-card')
  const planCallsAfterConflict=calls.filter(c=>c.action==='plan').length
  assert.equal(planCallsAfterConflict,1)
  await p.retry()
  assert.equal(calls.filter(c=>c.action==='plan').length,1,'retry after AI_HISTORY_CHANGED must not auto-confirm new summary')
  assert.equal(p.data.operationError,'')
  assert.equal(p.data.scrollInto,'plan-card')
  mode='summary-changed'
  await p.confirmPlan()
  assert.equal(calls.filter(c=>c.action==='plan').length,2)
  assert.equal(calls.filter(c=>c.action==='plan')[1].data.summaryId,'new-summary')
  await p.retry()
  assert.equal(calls.filter(c=>c.action==='plan').length,2,'retry after AI_PLAN_SUMMARY_CHANGED must not auto-confirm')
  mode='uncertain'
  await p.confirmPlan()
  assert.ok(p.pending)
  await p.retry()
  const planCalls=calls.filter(c=>c.action==='plan')
  assert.equal(planCalls.length,4)
  assert.equal(planCalls[2].id,planCalls[3].id,'uncertain plan retry must reuse original requestId')
  assert.equal(planCalls[3].data.summaryId,'third-summary')
})

test('member, trip and entry refreshes keep loaded content mounted during mutations while clearing on permission failure',async()=>{
  for(const wxml of ['members/members.wxml','entries/entries.wxml','cloud-trip/cloud-trip.wxml']){
    const text=fs.readFileSync(path.resolve(__dirname,'../../miniprogram/pages',wxml),'utf8')
    const initialLoading=wxml.startsWith('entries/') ? /wx:if="\{\{loading && !trip\}\}"/ : /wx:if="\{\{slowLoading && !trip\}\}"/
    assert.match(text,initialLoading)
  }
  let releaseList,revoked=false,calls=0,created=null
  const p=page('members/members.js',{
    '../../services/trips':{get:async()=>{if(revoked)throw Object.assign(new Error('无权限'),{code:'FORBIDDEN'});return{trip:{id:'t',name:'江门行',role:'owner',sharing:{bills:false,packing:false,photos:false}},offline:false}}},
    '../../services/members':{call:async(action)=>{
      calls++
      if(action==='invite.create'){created={id:'inv-1',token:'tok',expiresAt:Date.now()+60000};return created}
      if(action==='member.list'&&releaseList)return new Promise(r=>{releaseList=r})
      return{members:[{userId:'u1',displayName:'创建者',role:'owner',joinedAt:1000}],items:created?[created]:[]}
    }},
    '../../services/request':{newRequestId:()=> 'req-'+calls,isClearing:()=>false,isStale:()=>false}
  },{hideShareMenu(){}})
  p.onLoad({id:'t'})
  assert.equal(p.data.loading,true);assert.equal(p.data.trip,null)
  await p.load()
  assert.equal(p.data.loading,false);assert.equal(p.data.refreshing,false);assert.equal(p.data.trip.name,'江门行')
  releaseList=true
  const creating=p.createInvite()
  await new Promise(r=>setImmediate(r))
  assert.equal(p.data.trip.name,'江门行','loaded trip must remain visible while refreshing after mutation')
  assert.equal(p.data.refreshing,true)
  const beforeDup=calls
  await p.createInvite()
  assert.equal(calls,beforeDup,'mutations must be blocked while background refresh is in flight')
  const finish=releaseList;releaseList=null;finish({members:[{userId:'u1',displayName:'创建者',role:'owner',joinedAt:1000}]})
  await creating
  assert.equal(p.data.refreshing,false);assert.equal(p.data.invite.id,'inv-1')
  p.onHide();assert.equal(p.data.trip.name,'江门行','owner returning from share sheet keeps trip mounted')
  revoked=true;p.hidden=false;await p.load()
  assert.equal(p.data.trip,null);assert.equal(p.data.members.length,0);assert.equal(p.data.invite,null)
})

test('trips, assistant, home, memo and album keep confirmed session content mounted during refresh and clear on account switch',async()=>{
  let session='u1:0',holdTrips
  const userStub={sessionKey:()=>session}
  const reqStub={newRequestId:()=> 'r1',isClearing:()=>false,isStale:()=>false}
  const tp=page('trips/trips.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/trips':{list:async()=>holdTrips?new Promise(r=>{holdTrips=r}):{items:[{id:'t1',name:'开平两日',city:'江门',days:[{}],startDate:'2026-12-01'}],nextCursor:null,offline:false}}
  })
  await tp.load()
  assert.equal(tp.data.items.length,1)
  holdTrips=true;tp.onHide();assert.equal(tp.data.items.length,1,'owned trips stay mounted across tab switches for same session')
  tp.onShow();await new Promise(r=>setImmediate(r))
  assert.equal(tp.data.items.length,1,'returning to trips must not blank existing cards')
  assert.equal(tp.data.refreshing,true)
  const doneTrips=holdTrips;holdTrips=null;doneTrips({items:[{id:'t1',name:'开平两日',city:'江门',days:[{}],startDate:'2026-12-01'}],nextCursor:null,offline:false})
  await new Promise(r=>setImmediate(r));assert.equal(tp.data.refreshing,false)
  tp.scope({currentTarget:{dataset:{scope:'shared'}}});await new Promise(r=>setImmediate(r))
  tp.scope({currentTarget:{dataset:{scope:'owned'}}})
  assert.equal(tp.data.items.length,1,'switching back to owned restores cached scope immediately without blanking')
  await new Promise(r=>setImmediate(r))
  session='u2:0';tp.onShow();assert.equal(tp.data.items.length,0,'switching account immediately clears previous user trips')

  session='u1:0'
  let holdChat
  const ai=page('ai/ai.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/chat':{mockOn:()=>false,call:async()=>holdChat?new Promise(r=>{holdChat=r}):{version:1,messages:[{id:'m1',role:'assistant',text:'你好'}],modelAvailable:true}},
    '../../services/trips':{list:async()=>({items:[]})}
  },{getStorageSync:()=>''})
  await ai.load();assert.equal(ai.data.msgs.length,1)
  holdChat=true;const reloadAi=ai.load()
  assert.equal(ai.data.msgs.length,1,'refreshing assistant in same session keeps conversation visible')
  assert.equal(ai.data.refreshing,true)
  const doneChat=holdChat;holdChat=null;doneChat({version:1,messages:[{id:'m1',role:'assistant',text:'你好'}],modelAvailable:true})
  await reloadAi;assert.equal(ai.data.refreshing,false)

  let holdHome
  const hm=page('home/home.js',{
    '../../services/user':userStub,'../../services/request':reqStub,'../../services/legacy':{list:()=>[]},
    '../../services/trips':{list:async()=>holdHome?new Promise(r=>{holdHome=r}):{items:[{id:'h1',name:'待出发',startDate:'2099-01-01',days:[{}]}],nextCursor:null,offline:false}}
  },{getStorageSync:()=>''})
  await hm.refresh();assert.equal(hm.data.trips.length,1)
  holdHome=true;const reloadHome=hm.refresh()
  assert.equal(hm.data.trips.length,1,'home refresh keeps upcoming trips visible')
  assert.equal(hm.data.refreshing,true)
  const doneHome=holdHome;holdHome=null;doneHome({items:[{id:'h1',name:'待出发',startDate:'2099-01-01',days:[{}]}],nextCursor:null,offline:false})
  await reloadHome;assert.equal(hm.data.refreshing,false)

  let holdMemo
  const mm=page('reminder/reminder.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/reminders':{list:async()=>holdMemo?new Promise(r=>{holdMemo=r}):[{id:'r1',tripId:'',note:'带身份证',scheduledAt:1000,status:'memo'}],beijing:()=> '2026-12-01 09:00'},
    '../../services/trips':{list:async()=>({items:[],nextCursor:null,offline:false})}
  },{hideShareMenu(){}})
  await mm.load();assert.equal(mm.data.reminders.length,1);assert.equal(mm.data.loaded,true)
  holdMemo=true;const reloadMemo=mm.load()
  assert.equal(mm.data.reminders.length,1,'memo refresh keeps reminders visible')
  assert.equal(mm.data.refreshing,true)
  const doneMemo=holdMemo;holdMemo=null;doneMemo([{id:'r1',tripId:'',note:'带身份证',scheduledAt:1000,status:'memo'}])
  await reloadMemo;assert.equal(mm.data.refreshing,false)

  let holdPhotos
  const ph=page('photos/photos.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/trips':{get:async()=>({trip:{id:'t',name:'行程',role:'owner',sharing:{photos:false}},offline:false})},
    '../../services/photos':{call:async()=>holdPhotos?new Promise(r=>{holdPhotos=r}):{items:[{id:'p1',url:'https://img.example/1'}]},cleanup:async()=>({pending:false})}
  },{hideShareMenu(){}})
  ph.onLoad({id:'t'})
  await ph.load();assert.equal(ph.data.items.length,1)
  holdPhotos=true;const reloadPhotos=ph.load()
  await new Promise(r=>setImmediate(r))
  assert.equal(ph.data.items.length,1,'in-page album refresh keeps photos visible')
  assert.equal(ph.data.refreshing,true)
  const donePhotos=holdPhotos;holdPhotos=null;donePhotos({items:[{id:'p1',url:'https://img.example/1'}]})
  await reloadPhotos;assert.equal(ph.data.refreshing,false)
  ph.onHide();assert.equal(ph.data.items.length,0,'leaving album still clears signed URLs')

  const detail=page('cloud-trip/cloud-trip.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/trips':{
      get:async()=>({offline:false,trip:{
        id:'t1',name:'开平一日',city:'江门',startDate:'2026-12-01',role:'owner',version:2,
        days:[{
          date:'2026-12-01',
          items:[{name:'自力村碉楼群',spotId:'zilicun',period:'上午',durationMinutes:120,note:'观碉楼'},{name:'赤坎古镇',period:'下午',durationMinutes:90,note:'逛骑楼'}],
          schedule:{
            date:'2026-12-01',
            visits:[{itemIndex:1,startsAt:'09:30',endsAt:'11:30',openingStatus:'within_window'},{itemIndex:2,startsAt:'14:00',endsAt:'15:30',openingStatus:'unverified',openingNote:'开放时间待核实'}],
            legs:[{from:{kind:'origin'},to:{kind:'poi',itemIndex:1},transport:'drive',status:'unverified'},{from:{kind:'poi',itemIndex:1},to:{kind:'poi',itemIndex:2},transport:'drive',status:'verified',estimatedMinutes:25,source:{label:'样例来源'}}]
          }
        },{date:'2026-12-02',items:[{name:'手动点位',period:'上午',durationMinutes:60,note:''}]}]
      }}),
      historyPreview:async()=>({
        version:1,currentVersion:2,summary:{fields:[],days:[1]},
        currentRoute:{name:'开平一日',city:'江门',startDate:'2026-12-01',days:[{date:'2026-12-01',items:[{period:'上午',name:'自力村碉楼群',durationMinutes:120,note:''},{period:'下午',name:'启明里',durationMinutes:60,note:''}]}]},
        route:{name:'开平一日',city:'江门',startDate:'2026-12-01',days:[{date:'2026-12-01',items:[{period:'上午',name:'自力村碉楼群',durationMinutes:120,note:''},{period:'下午',name:'新会陈皮村',durationMinutes:90,note:''}]}]}
      })
    }
  },{hideShareMenu(){},setNavigationBarTitle(){}})
  detail.onLoad({id:'t1'});await detail.load()
  const day1=detail.data.viewDays[0],day2=detail.data.viewDays[1]
  assert.equal(day1.groups[0].items[0].seq,1)
  assert.equal(day1.groups[1].items[0].seq,2)
  assert.equal(day1.groups[0].items[0].hasSchedule,true)
  assert.equal(day1.groups[0].items[0].timeText,'09:30-11:30')
  assert.equal(day1.groups[0].items[0].openClass,'within_window')
  assert.match(day1.groups[0].items[0].legText,/出发地 → 自驾耗时待核实/)
  assert.match(day1.groups[1].items[0].legText,/上一站 → 自驾 约 25 分钟（样例来源）/)
  assert.equal(day2.groups[0].items[0].hasSchedule,false,'days without schedule stay clean')
  await detail.previewVersion({currentTarget:{dataset:{version:1}}})
  assert.equal(detail.data.historyPreview.beforeView.days[0].changed,true)
  assert.equal(detail.data.historyPreview.beforeView.days[0].items[0].diff,'')
  assert.equal(detail.data.historyPreview.beforeView.days[0].items[1].diff,'removed')
  assert.equal(detail.data.historyPreview.afterView.days[0].items[1].diff,'added')

  let switched=''
  const welcomeAi=assistant({},{switchTab:o=>{switched=o.url}})
  welcomeAi.tapCard({currentTarget:{dataset:{k:'kuangbiao'}}})
  assert.equal(welcomeAi.data.mode,undefined)
  assert.match(welcomeAi.data.input,/狂飙/)
  welcomeAi.tapCard({currentTarget:{dataset:{k:'food'}}})
  assert.equal(welcomeAi.data.mode,undefined)
  welcomeAi.tapCard({currentTarget:{dataset:{k:'guide'}}})
  assert.equal(switched,'/pages/explore/explore')

  const roadbook=page('trips/trips.js',{
    '../../services/user':userStub,'../../services/request':reqStub,
    '../../services/trips':{list:async()=>({items:[
      {id:'rb1',name:'五邑两日',city:'江门',startDate:'2099-01-05',days:[{items:[{name:'长堤'},{name:'启明里'}]},{items:[{name:'自力村'},{name:'梅家大院'}]}]},
      {id:'rb2',name:'往期行程',city:'江门',startDate:'2020-01-01',days:[{items:[]}]}
    ],nextCursor:null,offline:false})}
  })
  await roadbook.load()
  assert.equal(roadbook.data.items[0].daysCount,2)
  assert.equal(roadbook.data.items[0].stopCount,4)
  assert.equal(roadbook.data.items[0].routePreview,'长堤 → 启明里 → 自力村…')
  assert.equal(roadbook.data.items[0].statusClass,'st-upcoming')
  assert.equal(roadbook.data.items[1].statusText,'已结束')
})

test('assistant latest navigation preserves history reading until explicitly requested',()=>{
  const aiWxml=fs.readFileSync(path.resolve(__dirname,'../../miniprogram/pages/ai/ai.wxml'),'utf8')
  assert.doesNotMatch(aiWxml,/scroll-top=/,'avoid competing scrollTop and scrollInto bindings on chat scroll-view')
  assert.match(aiWxml,/class="latest-float"/)
  let setDataCalls=0
  const p=assistant({},{nextTick:fn=>fn()})
  const origSetData=p.setData.bind(p)
  p.setData=v=>{setDataCalls++;origSetData(v)}
  p.setData({chatOpen:true})
  p.openAtLatest=true
  const history={version:1,messages:[{id:'one',role:'assistant',text:'hello'}],modelAvailable:true}
  p.apply(history)
  assert.equal(p.data.scrollInto,'chat-bottom')
  setDataCalls=0
  p.lastScroll=300;p.onScroll({detail:{scrollTop:200}})
  assert.equal(p.data.showLatest,true)
  assert.equal(p.data.scrollInto,'')
  assert.equal(setDataCalls,1)
  p.onScroll({detail:{scrollTop:150}})
  p.onScroll({detail:{scrollTop:100}})
  assert.equal(setDataCalls,1,'continuous upward scrolling must not spam setData when showLatest is already true')
  p.apply({...history,version:2},true)
  assert.equal(p.data.scrollInto,'')
  setDataCalls=0
  p.goLatest()
  assert.equal(p.data.scrollInto,'chat-bottom')
  assert.equal(p.data.showLatest,false)
  assert.equal(setDataCalls,1,'jumping when scrollInto is empty finishes in one setData')
  p.goLatest()
  assert.equal(p.data.scrollInto,'chat-bottom')
  setDataCalls=0
  p.atLatest()
  assert.equal(p.data.scrollInto,'')
  p.atLatest()
  assert.equal(setDataCalls,1,'reaching bottom repeatedly must not spam setData')
})

test('sharing toggle updates directly from mutation response without serial page reloads while keeping conflict and retry safety',async()=>{
  const calls=[]
  let serverVersion=1,serverSharing={bills:false,packing:false,photos:false},failMode='',modal
  const p=page('members/members.js',{
    '../../services/trips':{
      get:async()=>{calls.push('trip.get');return{offline:false,trip:{id:'t1',name:'江门行',role:'owner',version:serverVersion,sharing:{...serverSharing}}}},
      sharing:async(trip,sharing,id)=>{
        calls.push({action:'trip.updateSharing',expectedVersion:trip.version,sharing,id})
        if(failMode==='uncertain'){failMode='';throw Object.assign(new Error('网络超时'),{code:'NETWORK_ERROR',uncertain:true})}
        if(failMode==='conflict'){failMode='';serverVersion=5;serverSharing={bills:true,packing:true,photos:false};throw Object.assign(new Error('版本已更新'),{code:'CONFLICT'})}
        serverVersion=trip.version+1;serverSharing={...sharing}
        return{id:'t1',name:'江门行',role:'owner',version:serverVersion,sharing:{...serverSharing}}
      }
    },
    '../../services/members':{call:async action=>{calls.push(action);return action==='member.list'?{members:[{userId:'u1',displayName:'创建者',role:'owner',joinedAt:1000}]}:{items:[],nextCursor:null}}},
    '../../services/request':{newRequestId:()=> 'share-req-'+calls.length,isClearing:()=>false,isStale:()=>false}
  },{hideShareMenu(){},showModal:o=>{modal=o}})
  p.onLoad({id:'t1'});await p.load()
  assert.deepEqual(calls,['trip.get','member.list','invite.list'])
  calls.length=0

  p.changeSharing({currentTarget:{dataset:{key:'bills'}},detail:{value:true}})
  assert.equal(p.data.switches[0].on,false,'switch must not claim enabled before modal and server confirmation')
  await modal.success({confirm:true})
  assert.equal(calls.length,1,'successful sharing update must not trigger trip.get/member.list/invite.list reload')
  assert.equal(calls[0].action,'trip.updateSharing')
  assert.equal(p.data.trip.version,2)
  assert.equal(p.data.switches[0].on,true)
  assert.match(p.data.sharingText,/账单/)
  assert.ok(p.lastTimings&&typeof p.lastTimings.updateSharingMs==='number')

  await p.changeSharing({currentTarget:{dataset:{key:'bills'}},detail:{value:false}})
  assert.equal(calls.length,2,'closing sharing updates directly in one cloud call using latest version')
  assert.equal(calls[1].expectedVersion,2)
  assert.equal(p.data.trip.version,3)
  assert.equal(p.data.switches[0].on,false)

  failMode='uncertain'
  p.changeSharing({currentTarget:{dataset:{key:'photos'}},detail:{value:true}})
  await modal.success({confirm:true})
  assert.equal(p.data.uncertain,true)
  assert.equal(p.data.switches[2].on,false,'uncertain failure must keep unconfirmed switch off')
  const firstId=calls.at(-1).id
  await p.retry()
  assert.equal(calls.at(-1).id,firstId,'uncertain retry reuses identical requestId')
  assert.equal(p.data.switches[2].on,true)
  assert.equal(p.data.trip.version,4)

  calls.length=0;failMode='conflict'
  await p.changeSharing({currentTarget:{dataset:{key:'photos'}},detail:{value:false}})
  assert.deepEqual(calls.slice(1),['trip.get','member.list','invite.list'],'version conflict resyncs authoritative state')
  assert.equal(p.data.trip.version,5)
  assert.equal(p.data.switches[0].on,true)
  assert.equal(p.data.switches[1].on,true)
})

test('single-day adjustment defaults to day 1 while multi-day requires explicit day selection and retry labels match actions',async()=>{
  const sent=[],tripsById={
    one:{id:'1'.repeat(64),name:'单日游',role:'owner',version:1,days:[{date:'2026-12-01',items:[{name:'长堤历史文化街区'}]}]},
    two:{id:'2'.repeat(64),name:'两日游',role:'owner',version:1,days:[{date:'2026-12-01',items:[]},{date:'2026-12-02',items:[]}]}
  }
  let currentTrip=tripsById.one
  const p=assistant({
    call:async(action,data)=>{
      sent.push({action,data})
      if(action==='history')return{version:1,messages:[],modelAvailable:true,planning:{status:'ready',summaryId:'s1',conditions:{span:1,region:'蓬江区',startDate:null,transport:'drive',preferences:{interests:[]}},missing:[],issues:[]}}
      if(action==='plan')throw Object.assign(new Error('需求摘要已变化'),{code:'AI_PLAN_SUMMARY_CHANGED'})
      return{version:2,messages:[],modelAvailable:true}
    }
  })
  p.setEditTarget(currentTrip)
  assert.equal(p.data.target.dayLabels[0],'选择调整哪一天')
  assert.equal(p.data.editDay,0,'single-day trip defaults to its only day')
  assert.deepEqual([...p.data.stopLabels],['整天','1 · 长堤历史文化街区'])
  p.data.ready=true;p.targetId=currentTrip.id;p.data.input='下午换成启明里'
  await p.send()
  assert.deepEqual({...sent.at(-1).data.editScope},{baseVersion:1,day:1})

  currentTrip=tripsById.two
  p.setEditTarget(currentTrip)
  assert.equal(p.data.editDay,-1,'multi-day trip resets to explicit day selection')
  p.targetId=currentTrip.id;p.data.input='改一下安排'
  const before=sent.length
  await p.send()
  assert.equal(sent.length,before)
  assert.match(p.data.operationError,/选择调整哪一天/)
  assert.equal(p.data.retryLabel,'重试提交')

  p.clearTarget();await p.load()
  await p.confirmPlan()
  assert.equal(p.data.retryLabel,'查看最新摘要')
  p.data.ready=false;p.failed=null
  await p.send()
  assert.equal(p.data.retryLabel,'重新读取')
})

test('day blindbox requires separate condition and draw confirmation; stale retry never draws automatically',async()=>{
 const calls=[],summary={status:'ready',summaryId:'summary',conditions:{region:'新会区',startDate:null,transport:'drive'}}
 const p=page('day-blindbox/day-blindbox.js',{
  '../../services/chat':{preferences:()=>({interests:[]}),call:async(action,data)=>{calls.push({action,data});if(action==='history')return{version:0};if(action==='send')return{version:1,planning:summary};throw Object.assign(new Error('stale'),{code:'AI_HISTORY_CHANGED'})}},
  '../../services/request':{newRequestId:()=> 'day-request'},'../../services/user':{me:async()=>({id:'actor'})}
 },{getStorageSync:()=>({})})
 await p.onShow();assert.deepEqual(calls.map(c=>c.action),['history'])
 await p.prepare();assert.deepEqual(calls.map(c=>c.action),['history','send'])
 await p.confirm();assert.equal(calls.at(-1).action,'blindbox');assert.equal(p.data.summary,null)
 await p.retry();assert.equal(calls.at(-1).action,'history');assert.equal(calls.filter(c=>c.action==='blindbox').length,1)
})

test('day blindbox marks insufficient regions and refreshes coverage when nearby selection changes',()=>{
 const p=page('day-blindbox/day-blindbox.js',{})
 p.data.ready=true
 p.change({currentTarget:{dataset:{key:'region'}},detail:{value:'1'}})
 assert.equal(p.data.unavailable,false)
 p.change({currentTarget:{dataset:{key:'includeNearby'}},detail:{value:false}})
 assert.equal(p.data.unavailable,true)
 p.prepare();assert.match(p.data.error,/资料不足/)
 assert.match(p.data.regionLabels[1],/暂缺/)
 p.change({currentTarget:{dataset:{key:'region'}},detail:{value:'3'}})
 assert.equal(p.data.unavailable,false)
})

test('day blindbox saves only after unchanged-date confirmation and ignores a late modal after leaving',async()=>{
 const calls=[];let modal
 const p=page('day-blindbox/day-blindbox.js',{
  '../../services/chat':{call:async(action,data)=>{calls.push({action,data});return{history:{version:2}}}},
  '../../services/request':{newRequestId:()=> 'day-save-request'},
  '../../services/user':{me:async()=>({id:'actor'})}
 },{showModal:o=>{modal=o}})
 p.hidden=false;p.generation=1;p.actor='actor:0'
 Object.assign(p.data,{messageId:'draft',date:'2026-12-08',datePending:false,ready:true})
 p.save();assert.equal(calls.length,0)
 modal.success({confirm:false});assert.equal(calls.length,0)
 p.save();p.data.date='2026-12-09';modal.success({confirm:true});assert.equal(calls.length,0)
 p.save();p.onHide();p.hidden=false;modal.success({confirm:true});assert.equal(calls.length,0)
 Object.assign(p.data,{messageId:'draft',date:'2026-12-08'})
 p.save();modal.success({confirm:true});await new Promise(resolve=>setImmediate(resolve))
 assert.equal(calls.length,1);assert.equal(calls[0].action,'save')
 assert.equal(calls[0].data.startDate,'2026-12-08');assert.equal(p.data.saved,true)
})

test('day blindbox retains original preview on exhausted redraw and reuses only after explicit choice',async()=>{
 const calls=[],old={title:'old',days:[{items:[{poiId:'changdi'}]}]}
 const p=page('day-blindbox/day-blindbox.js',{
  '../../services/chat':{call:async(action,data)=>{calls.push({action,data});return{version:3,planning:{summaryId:'latest-summary'},messages:[{blindboxStatus:'exhausted',draft:null,text:'暂无其他组合'}]}}},
  '../../services/request':{newRequestId:()=> 'reuse-request'},'../../services/user':{me:async()=>({id:'actor'})}
 })
 p.hidden=false;p.actor='actor:0';Object.assign(p.data,{draft:old,messageId:'original',ready:true})
 await p.run('blindbox',{version:2,summaryId:'s'})
 assert.equal(p.data.draft,old);assert.equal(p.data.messageId,'original');assert.equal(p.data.canReuse,true)
 assert.equal(calls.length,1)
 await p.reusePrevious();assert.equal(calls.length,2);assert.equal(calls[1].data.reuse,true)
 assert.equal(calls[1].data.summaryId,'latest-summary')
 p.change({currentTarget:{dataset:{key:'datePending'}},detail:{value:false}})
 assert.equal(p.data.canReuse,false);assert.equal(p.data.draft,null)
})

test('day blindbox reload keeps edited preferences and revokes the old reuse authorization',async()=>{
 const p=page('day-blindbox/day-blindbox.js',{
  '../../services/chat':{preferences:()=>({interests:[],family:false,relaxed:false}),call:async()=>({version:4})},
  '../../services/user':{me:async()=>({id:'actor'})}
 },{getStorageSync:()=>({})})
 p.hidden=false;p.preferencesInitialized=true
 Object.assign(p.data,{family:true,includeNearby:false,canReuse:true,summary:{summaryId:'old'},draft:{title:'old'}})
 await p.load()
 assert.equal(p.data.family,true);assert.equal(p.data.includeNearby,false)
 assert.equal(p.data.canReuse,false);assert.equal(p.data.summary,null);assert.equal(p.data.draft,null)
})

test('adjusting an older Agent card routes the next message to that exact draft',async()=>{
  const chat=require('../../miniprogram/services/chat'),sent=[]
  const p=assistant({question:chat.question,call:async(action,data)=>{
    sent.push({action,data});return {version:4,messages:[]}
  }})
  const priorWx=global.wx
  global.wx={getStorageSync:()=>({})}
  try{
    const card={id:'a'.repeat(64),draft:{title:'新会一日',days:[]}}
    Object.assign(p.data,{ready:true,mode:'agent',version:3,msgs:[card,{id:'later',text:'后来的一条消息'}]})
    p.adjustDraft({currentTarget:{dataset:{id:card.id}}})
    p.onInput({detail:{value:p.data.input+'我不想去新会人民会堂，帮我换一个'}})
    await p.send()
    assert.equal(sent.length,1)
    assert.equal(sent[0].action,'send')
    assert.equal(sent[0].data.draftMessageId,card.id)
    assert.equal(sent[0].data.intent,undefined)
  }finally{global.wx=priorWx}
})

test('a named stop swap in Agent mode uses the current draft and the normal chat save flow',async()=>{
  const sent=[]
  const p=assistant({call:async(action,data)=>{
    sent.push({action,data});return {version:2,messages:[]}
  }})
  const card={id:'a'.repeat(64),draft:{days:[{items:[{name:'新会人民会堂'}]}]}}
  Object.assign(p.data,{ready:true,mode:'agent',version:1,msgs:[card],input:'我不想去新会人民会堂，帮我换一个'})
  await p.send()
  assert.equal(sent.length,1)
  assert.equal(sent[0].action,'send')
  assert.equal(sent[0].data.draftMessageId,undefined)
  assert.equal(sent[0].data.conversation,true)
})
