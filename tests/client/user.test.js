const {test}=require('node:test')
const assert=require('node:assert/strict')
const values=new Map(),calls=[]
let transport
global.wx={getStorageSync:k=>structuredClone(values.get(k)),setStorageSync:(k,v)=>values.set(k,structuredClone(v)),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),cloud:{callFunction:args=>{calls.push(args.data.action);return transport(args.data)}}}
const user=require('../../miniprogram/services/user'),trips=require('../../miniprogram/services/trips'),request=require('../../miniprogram/services/request')
const ok=data=>({result:{ok:true,data}})
test('failed startup identity removes only cloud caches and cannot use a previous cached identity',async()=>{
  values.set('gx_cloud_v1_alice',{old:{id:'old',role:'owner'}});values.set('gx_cloud_v1_bob_2',{})
  values.set('quiz_answers',{who:'独自'});values.set('blindbox_history',['长堤']);values.set('gx_clear_pending_v1',{userId:'alice',requestId:'resume-clear'})
  transport=async()=>{throw new Error('offline')}
  await assert.rejects(user.me(),{code:'NETWORK_ERROR'})
  assert.equal(user.current(),null);assert.equal([...values.keys()].some(k=>k.startsWith('gx_cloud_v1_')),false)
  assert.equal(values.get('quiz_answers').who,'独自');assert.ok(values.get('gx_clear_pending_v1'));assert.ok(values.has('blindbox_history'))
  await assert.rejects(trips.get('old'),{code:'NETWORK_ERROR'})
  assert.deepEqual(calls,['user.me','user.me'])
  values.delete('gx_clear_pending_v1')
})
test('forced reconnect failure revokes identity and rejects a late read; recovery requires a fresh confirmation',async()=>{
  transport=async data=>ok(data.action==='user.me'?{id:'alice',displayName:'旅行者'}:{id:'trip-a',role:'owner',name:'private'})
  await trips.get('trip-a');assert.equal(user.current().id,'alice')
  let release,entered
  const started=new Promise(r=>{entered=r})
  transport=async data=>{if(data.action==='trip.get'){entered();return new Promise(r=>{release=()=>r(ok({id:'trip-a',role:'owner',name:'late private'}))})}throw new Error('offline')}
  const old=trips.get('trip-a');await started
  await assert.rejects(user.me(true),{code:'NETWORK_ERROR'})
  assert.equal(user.current(),null);assert.equal(values.has('gx_cloud_v1_alice'),false)
  await assert.rejects(request.call('trip.get',{id:'trip-a'}),{code:'UNAUTHENTICATED'})
  release();await assert.rejects(old,{code:'UNAUTHENTICATED'})
  transport=async()=>ok({id:'bob',displayName:'新身份'})
  assert.equal((await user.me()).id,'bob')
  assert.equal(values.has('gx_cloud_v1_alice'),false)
})
test('switching accounts with the same epoch rejects old responses before they enter the new cache',async()=>{
  let release,entered
  const started=new Promise(r=>{entered=r})
  transport=async data=>{if(data.action==='trip.get'){entered();return new Promise(r=>{release=()=>r(ok({id:'bob-trip',role:'owner',name:'bob private'}))})}return ok({id:'charlie',displayName:'另一个身份'})}
  const old=trips.get('bob-trip');await started
  await user.me(true);assert.equal(user.current().id,'charlie')
  release();await assert.rejects(old,{code:'UNAUTHENTICATED'})
  assert.equal(JSON.stringify([...values.values()]).includes('bob private'),false)
})
test('a late identity refresh cannot undo a newly saved display name',async()=>{
  let release
  transport=async data=>data.action==='user.me'?new Promise(r=>{release=()=>r(ok({id:'charlie',displayName:'旧名字'}))}):ok({id:'charlie',displayName:'新名字'})
  const refresh=user.me(true)
  assert.equal((await user.update('新名字')).displayName,'新名字')
  release();assert.equal((await refresh).displayName,'新名字')
  assert.equal(user.current().displayName,'新名字')
})
