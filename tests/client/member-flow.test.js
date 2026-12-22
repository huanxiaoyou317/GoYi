const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram'),event=data=>({currentTarget:{dataset:data}})
const settle=()=>new Promise(resolve=>setImmediate(resolve))
async function setup(){
  const storage=new Map(),calls=[],modals=[],navigation=[];let seq=0
  const h={actor:'alice',time:1794844800000,hold:'',failBefore:'',failAfter:'',calls,modals,navigation}
  const api=createApi({db:memory(),appId:'member-flow',now:()=>h.time})
  h.raw=(action,data={},actor=h.actor)=>api({action,data,requestId:'member-direct-'+(++seq)},{APPID:'member-flow',OPENID:actor})
  h.direct=async(...args)=>{const result=await h.raw(...args);assert.equal(result.ok,true,JSON.stringify(result));return result.data}
  const wx={getStorageSync:k=>structuredClone(storage.get(k)||''),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),removeStorageSync:k=>storage.delete(k),getStorageInfoSync:()=>({keys:[...storage.keys()]}),
    hideShareMenu(){},setNavigationBarTitle(){},showToast(){},showModal:o=>modals.push(o),switchTab:o=>navigation.push(o.url),redirectTo:o=>navigation.push(o.url),navigateTo:o=>navigation.push(o.url),
    cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data))
      if(h.failBefore===data.action){h.failBefore='';throw new Error('network timeout')}
      const result=await api(data,{APPID:'member-flow',OPENID:h.actor})
      if(h.hold===data.action){h.hold='';await new Promise(resolve=>{h.release=resolve})}
      if(h.failAfter===data.action){h.failAfter='';throw new Error('network response lost')}
      return {result}
    }}}
  global.wx=wx
  for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
  for(const name of ['user','trips','members'])h[name]=require(path.join(root,'services',name))
  h.actorAs=async actor=>{h.actor=actor;await h.user.me(true)}
  h.trip=await h.trips.create({name:'邀请行程',city:'江门',startDate:'2026-11-18',budgetCents:12345,note:'不共享的备注',days:[{items:[{name:'长堤',spotId:'changdi',period:'上午',durationMinutes:30}]}]},'member-trip-create')
  h.page=async(file='members/members',query={id:h.trip.id})=>{
    const filename=path.join(root,'pages',file+'.js');let definition
    class Clock extends Date{static now(){return h.time}}
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,Date:Clock,require:name=>require(path.resolve(path.dirname(filename),name))})
    const p=Object.assign({},definition,{data:structuredClone(definition.data),setData(value){Object.assign(this.data,value)}})
    p.onLoad(query);await p.onShow();return p
  }
  h.invite=()=>h.direct('invite.create',{tripId:h.trip.id},'alice')
  return h
}

test('invite loss retries one token, previews no route, accepts once and shows the latest read-only route',async()=>{
  const h=await setup(),owner=await h.page();assert.match(owner.data.sharingText,/未共享/)
  h.failAfter='invite.create';await owner.createInvite();assert.equal(owner.data.uncertain,true);assert.equal(owner.onShareAppMessage().path,'/pages/explore/explore')
  await owner.retry();assert.equal(owner.data.uncertain,false)
  const issued=h.calls.filter(c=>c.action==='invite.create');assert.equal(issued[0].requestId,issued[1].requestId)
  const invite=owner.data.invite,share=owner.onShareAppMessage();assert.equal(share.path,'/pages/invite/invite?token='+invite.token)
  await h.actorAs('bob');const join=await h.page('invite/invite',{token:invite.token})
  assert.equal(join.data.invite.name,h.trip.name);assert.equal('days' in join.data.invite,false);assert.equal('note' in join.data.invite,false)
  assert.equal((await h.direct('trip.list',{scope:'shared'})).items.length,0)
  h.failAfter='invite.accept';await join.join();assert.ok(join.data.error);await join.load()
  assert.equal(h.navigation.at(-1),'/pages/cloud-trip/cloud-trip?id='+h.trip.id)
  assert.equal((await h.direct('trip.list',{scope:'shared'})).items.length,1)
  assert.equal((await h.raw('invite.accept',{token:invite.token},'eve')).error.code,'INVITE_INVALID')
  await h.actorAs('alice');await owner.load();assert.equal(owner.data.invite,null)
  await h.trips.update((await h.trips.get(h.trip.id)).trip,{...h.trips.routeOf(h.trip),name:'更新后的路线'},'member-route-update')
  await h.actorAs('bob');const detail=await h.page('cloud-trip/cloud-trip');assert.equal(detail.data.trip.name,'更新后的路线');assert.equal(detail.data.trip.role,'viewer')
  detail.edit();assert.equal(detail.data.editing,false);assert.equal('note' in detail.data.trip,false);assert.equal('budgetCents' in detail.data.trip,false)
  const result=await h.raw('trip.update',{id:h.trip.id,expectedVersion:detail.data.trip.version,route:h.trips.routeOf(h.trip)})
  assert.equal(result.error.code,'FORBIDDEN')
  detail.openSpot(event({id:'changdi'}));assert.equal(h.navigation.at(-1),'/pages/spot/spot?id=changdi')
})

test('sharing requires confirmation, restores failed switches, retries the same request and applies to all members and future entries',async()=>{
  const h=await setup()
  for(const actor of ['bob','eve'])await h.direct('invite.accept',{token:(await h.invite()).token},actor)
  const p=await h.page();p.changeSharing({...event({key:'bills'}),detail:{value:true}})
  assert.match(h.modals.at(-1).content,/全部现有和以后新增/);await h.modals.at(-1).success({confirm:false})
  assert.equal(p.data.trip.sharing.bills,false)
  p.changeSharing({...event({key:'bills'}),detail:{value:true}});h.failBefore='trip.updateSharing';await h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.uncertain,true);assert.equal(p.data.switches.find(x=>x.key==='bills').on,false)
  const before=h.calls.length;p.changeSharing({...event({key:'packing'}),detail:{value:true}});assert.equal(h.calls.length,before)
  await p.retry();assert.equal(p.data.trip.sharing.bills,true);assert.equal(p.data.trip.sharing.packing,false);assert.equal(p.data.trip.sharing.photos,false)
  const writes=h.calls.filter(c=>c.action==='trip.updateSharing');assert.equal(writes[0].requestId,writes[1].requestId)
  await h.direct('bill.create',{tripId:h.trip.id,entry:{category:'交通',amountCents:30,date:'2026-11-18',note:''}})
  for(const actor of ['bob','eve']){
    assert.equal((await h.direct('bill.list',{tripId:h.trip.id},actor)).items.length,1)
    assert.equal((await h.direct('trip.get',{id:h.trip.id},actor)).budgetCents,12345)
    assert.equal((await h.raw('packing.list',{tripId:h.trip.id},actor)).error.code,'FORBIDDEN')
  }
  await p.changeSharing({...event({key:'bills'}),detail:{value:false}})
  assert.equal((await h.raw('bill.list',{tripId:h.trip.id},'bob')).error.code,'FORBIDDEN')
  assert.equal('budgetCents' in await h.direct('trip.get',{id:h.trip.id},'bob'),false)
  const current=(await h.trips.get(h.trip.id)).trip
  await h.trips.update(current,{...h.trips.routeOf(current),name:'另一设备的新路线'},'member-sharing-conflict')
  p.changeSharing({...event({key:'packing'}),detail:{value:true}});await h.modals.at(-1).success({confirm:true})
  assert.match(p.data.operationError,/已被修改/);assert.equal(p.data.trip.name,'另一设备的新路线');assert.equal(p.data.trip.sharing.packing,false);assert.equal(p.data.uncertain,false)
  p.changeSharing({...event({key:'packing'}),detail:{value:true}});const stale=h.modals.at(-1);p.onHide();await p.onShow()
  const count=h.calls.length;await stale.success({confirm:true});assert.equal(h.calls.length,count)
})

test('member names and dates refresh, removal needs confirmation, and background leave never redirects another page',async()=>{
  const h=await setup(),first=await h.invite();await h.direct('invite.accept',{token:first.token},'bob')
  const bob=await h.direct('user.update',{displayName:'同伴小陈'},'bob'),p=await h.page()
  assert.equal(p.data.members[0].role,'owner');assert.equal(p.data.members[1].displayName,'同伴小陈');assert.match(p.data.members[1].joined,/2026-/)
  const count=h.modals.length;p.removeMember(event({id:p.data.members[0].userId}));p.leave();assert.equal(h.modals.length,count)
  p.removeMember(event({id:bob.id}));assert.match(h.modals.at(-1).content,/截图无法收回/);await h.modals.at(-1).success({confirm:false})
  assert.equal((await h.direct('member.list',{tripId:h.trip.id})).members.length,2)
  p.removeMember(event({id:bob.id}));await h.modals.at(-1).success({confirm:true})
  assert.equal((await h.raw('trip.get',{id:h.trip.id},'bob')).error.code,'NOT_FOUND')
  assert.equal((await h.direct('trip.list',{scope:'shared'},'bob')).items.length,0)
  assert.equal((await h.raw('invite.accept',{token:first.token},'bob')).error.code,'INVITE_INVALID')
  const second=await h.invite();await h.direct('invite.accept',{token:second.token},'bob');await h.actorAs('bob')
  const viewer=await h.page();viewer.leave();await h.modals.at(-1).success({confirm:false});assert.equal((await h.direct('trip.list',{scope:'shared'})).items.length,1)
  viewer.leave();h.hold='member.leave';const leaving=h.modals.at(-1).success({confirm:true});await settle();viewer.onHide();h.release();await leaving
  assert.equal(h.navigation.length,0);await viewer.onShow();assert.equal(h.navigation.at(-1),'/pages/trips/trips')
  assert.equal((await h.direct('trip.list',{scope:'shared'})).items.length,0)
  assert.equal((await h.raw('invite.accept',{token:second.token})).error.code,'INVITE_INVALID')
})

test('unused invitations paginate and expired or revoked selections cannot remain shareable',async()=>{
  const h=await setup();for(let i=0;i<25;i++)await h.invite()
  const p=await h.page();assert.equal(p.data.invites.length,25)
  await p.createInvite();assert.equal(p.data.invites.length,26);const revoked=p.data.invite
  await p.revoke(event({id:revoked.id}));assert.equal(p.data.invite,null)
  assert.equal((await h.raw('invite.preview',{token:revoked.token},'bob')).error.code,'INVITE_INVALID')
  await p.createInvite();const expired=p.data.invite;h.time=expired.expiresAt
  assert.equal(p.onShareAppMessage().path,'/pages/explore/explore');await p.load();assert.equal(p.data.invites.length,0);assert.equal(p.data.invite,null)
  assert.equal((await h.raw('invite.preview',{token:expired.token},'bob')).error.code,'INVITE_INVALID')
  const own=await h.page('invite/invite',{token:expired.token});assert.equal(own.data.invite,null);assert.equal(h.navigation.at(-1),'/pages/cloud-trip/cloud-trip?id='+h.trip.id)
})

test('invitation creation completing after unload never writes the old page',async()=>{
  const h=await setup(),p=await h.page();h.hold='invite.create';const pending=p.createInvite();await settle()
  p.onUnload();p.setData=()=>{throw new Error('unloaded members page')};h.release();await pending
  assert.equal(h.navigation.length,0);assert.equal((await h.direct('invite.list',{tripId:h.trip.id})).items.length,1)
})

test('acceptance completing after unload is recorded once without page writes or navigation',async()=>{
  const h=await setup(),invite=await h.invite();await h.actorAs('bob');const p=await h.page('invite/invite',{token:invite.token})
  h.hold='invite.accept';const pending=p.join();await settle();p.onUnload();p.setData=()=>{throw new Error('unloaded invite page')};h.release();await pending
  assert.equal(h.navigation.length,0);assert.equal((await h.direct('trip.list',{scope:'shared'})).items.length,1)
  await h.page('invite/invite',{token:invite.token});assert.equal(h.navigation.at(-1),'/pages/cloud-trip/cloud-trip?id='+h.trip.id)
})
