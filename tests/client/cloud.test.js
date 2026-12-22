const {test} = require('node:test')
const assert = require('node:assert/strict')
const values = new Map()
global.wx = { getStorageSync:key=>values.get(key),setStorageSync:(key,v)=>values.set(key,structuredClone(v)),removeStorageSync:key=>values.delete(key),
  cloud:{ callFunction:async()=>({result:{ok:true,data:{id:'user-a',displayName:'旅行者'}}}) } }
const request = require('../../miniprogram/services/request')
const trips = require('../../miniprogram/services/trips')
test('successful identity scopes cache; denied reads never fall back; transport failure reads own cache only',async()=>{
  await require('../../miniprogram/services/user').me()
  wx.cloud.callFunction = async()=>({result:{ok:true,data:{id:'trip-a',role:'owner',name:'本人行程'}}})
  assert.equal((await trips.get('trip-a')).trip.name,'本人行程')
  wx.cloud.callFunction = async()=>{throw new Error('offline')}
  assert.equal((await trips.get('trip-a')).offline,true)
  wx.cloud.callFunction = async()=>({result:{ok:false,error:{code:'NOT_FOUND'}}})
  await assert.rejects(trips.get('trip-a'),{code:'NOT_FOUND'})
  wx.cloud.callFunction = async()=>{throw new Error('offline')}
  await assert.rejects(trips.get('trip-a'),{code:'NETWORK_ERROR'})
})
test('viewer responses are never written to persistent storage',async()=>{
  wx.cloud.callFunction = async()=>({result:{ok:true,data:{id:'shared-trip',role:'viewer',name:'共享'}}})
  await trips.get('shared-trip')
  assert.equal(JSON.stringify([...values.values()]).includes('shared-trip'),false)
})
test('business errors preserved; unexpected envelopes cannot look successful',async()=>{
  wx.cloud.callFunction = async()=>({result:{}})
  await assert.rejects(request.call('trip.list',{}),{code:'INVALID_RESPONSE'})
  wx.cloud.callFunction = async()=>({result:{ok:false,error:{code:'CONFLICT'}}})
  await assert.rejects(request.call('trip.list',{}),{code:'CONFLICT'})
})
test('explicit list denial clears identity-scoped cache before subsequent offline access',async()=>{
  wx.cloud.callFunction = async()=>({result:{ok:true,data:{items:[{id:'old-trip',role:'owner',name:'old'}],nextCursor:null}}})
  await trips.list('owned')
  wx.cloud.callFunction = async()=>({result:{ok:false,error:{code:'UNAUTHENTICATED'}}})
  await assert.rejects(trips.list('owned'),{code:'UNAUTHENTICATED'})
  wx.cloud.callFunction = async()=>{throw new Error('offline')}
  await assert.rejects(trips.list('owned'),{code:'NETWORK_ERROR'})
})
test('identity denial in shared list also invalidates all owner caches',async()=>{
  wx.cloud.callFunction = async({data})=>({result:{ok:true,data:data.action==='user.me'?{id:'user-a',displayName:'旅行者'}:{items:[{id:'old-trip',role:'owner',name:'old'}],nextCursor:null}}})
  await trips.list('owned')
  wx.cloud.callFunction = async()=>({result:{ok:false,error:{code:'UNAUTHENTICATED'}}})
  await assert.rejects(trips.list('shared'),{code:'UNAUTHENTICATED'})
  wx.cloud.callFunction = async()=>{throw new Error('offline')}
  await assert.rejects(trips.list('owned'),{code:'NETWORK_ERROR'})
})
