const {test}=require('node:test')
const assert=require('node:assert/strict')
const request=require('../../miniprogram/services/request')

test('client retains its own failure request id without trusting a returned id or changing retry uncertainty',async()=>{
  global.wx={cloud:{callFunction:async()=>({result:{ok:false,requestId:'UNTRUSTED_RESPONSE',error:{code:'AI_INVALID_OUTPUT'}}})}}
  await assert.rejects(request.call('chat.send',{},'client-request-id'),e=>e.requestId==='client-request-id'&&e.code==='AI_INVALID_OUTPUT'&&!e.uncertain&&!e.message.includes('UNTRUSTED'))
  global.wx.cloud.callFunction=async()=>{throw new Error('network PRIVATE')}
  await assert.rejects(request.call('chat.send',{},'client-network-id'),e=>e.requestId==='client-network-id'&&e.code==='NETWORK_ERROR'&&e.uncertain===true&&!e.message.includes('PRIVATE'))
})
