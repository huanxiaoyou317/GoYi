const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const hash=require('../../cloudfunctions/api/shared/hash')
const {memory}=require('./memory')
const {spots}=require('../../cloudfunctions/api/knowledge.json')
// A synthetic one-pixel PNG stands in for WeChat's binary response. It is not a usable Mini Program code.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSmsAAAAASUVORK5CYII=','base64')
function setup(admins=[hash('app\0admin')]){
  const db=memory(),generated=[],uploaded=[];let time=1000,sequence=0
  const cloud={openapi:{wxacode:{getUnlimited:async args=>{generated.push(args);return{buffer:png}}}},
    uploadFile:async args=>{uploaded.push(args);return{fileID:'cloud://test/'+args.cloudPath}}}
  const api=createApi({db,appId:'app',now:()=>time,cloud,adminUserIds:admins})
  const call=(data={spotId:'changdi'},actor='admin',extras={})=>api({action:'spotCode.generate',requestId:'code-request-'+(++sequence),data,...extras},{APPID:'app',OPENID:actor,isAdmin:true})
  return {api,call,db,cloud,generated,uploaded,advance:ms=>{time+=ms}}
}
test('spot code generation is disabled without configured admin IDs and cannot be granted by request data',async()=>{
  const s=setup([])
  assert.equal((await s.call()).error.code,'FORBIDDEN');assert.equal(s.generated.length,0)
  const a=setup()
  assert.equal((await a.call({spotId:'changdi'},'ordinary',{userInfo:{OPENID:'admin',isAdmin:true}})).error.code,'FORBIDDEN')
  assert.equal((await a.call({spotId:'changdi',isAdmin:true},'ordinary')).error.code,'FORBIDDEN')
  assert.equal((await a.call({spotId:'changdi',page:'pages/private/private'})).error.code,'INVALID_INPUT')
  assert.equal((await a.call({spotId:'unknown'})).error.code,'INVALID_INPUT')
  assert.equal((await a.call({spotId:'changdi',envVersion:'develop'})).error.code,'INVALID_INPUT')
  const spoof=await a.api({action:'spotCode.generate',requestId:'wrong-app-request',data:{spotId:'changdi'}},{APPID:'wrong',OPENID:'admin'})
  assert.equal(spoof.error.code,'UNAUTHENTICATED');assert.equal(a.generated.length,0)
  const unavailable=createApi({db:memory(),appId:'app',adminUserIds:[hash('app\0admin')]})
  const missing=await unavailable({action:'spotCode.generate',requestId:'no-sdk-request',data:{spotId:'changdi'}},{APPID:'app',OPENID:'admin'})
  assert.equal(missing.error.code,'CODE_UNAVAILABLE')
})
test('all six codes use fixed page and scenes, persist and reuse assets, with separate trial/release caches',async()=>{
  const {call,generated,uploaded}=setup()
  for(const spot of spots){
    const first=await call({spotId:spot.id})
    assert.equal(first.ok,true);assert.equal(first.data.scene,spot.sceneCode);assert.equal(first.data.reused,false)
    assert.equal(first.data.fileID,'cloud://test/spot-codes/v1/trial/'+spot.sceneCode+'.png')
    const again=await call({spotId:spot.id})
    assert.equal(again.data.reused,true);assert.equal(again.data.fileID,first.data.fileID)
  }
  assert.equal(generated.length,6);assert.equal(uploaded.length,6)
  assert.deepEqual(generated.map(g=>g.scene),['CD','RM','YM','CC','ZL','MJ'])
  for(const params of generated){assert.equal(params.page,'pages/spot/spot');assert.equal(params.envVersion,'trial');assert.equal(params.checkPath,false)}
  const release=await call({spotId:'changdi',envVersion:'release'})
  assert.equal(release.ok,true);assert.match(release.data.fileID,/\/release\/CD.png$/);assert.equal(generated[6].checkPath,true)
})
test('provider errors, JSON payloads and upload failures never produce a ready code and can be retried',async()=>{
  const {call,cloud,uploaded}=setup(),original=cloud.openapi.wxacode.getUnlimited,upload=cloud.uploadFile
  cloud.openapi.wxacode.getUnlimited=async()=>{throw new Error('provider failure with private detail')}
  let result=await call();assert.equal(result.error.code,'CODE_GENERATION_FAILED');assert.equal(JSON.stringify(result).includes('private detail'),false)
  cloud.openapi.wxacode.getUnlimited=async()=>({buffer:Buffer.from('{"errcode":41030}')})
  assert.equal((await call()).error.code,'CODE_GENERATION_FAILED');assert.equal(uploaded.length,0)
  cloud.openapi.wxacode.getUnlimited=original;cloud.uploadFile=async()=>({fileID:''})
  assert.equal((await call()).error.code,'CODE_GENERATION_FAILED')
  cloud.uploadFile=upload
  const success=await call();assert.equal(success.ok,true);assert.equal(success.data.reused,false)
  assert.equal((await call()).data.reused,true)
})
test('concurrent generation takes one lease, and a late timed-out worker cannot replace the new ready result',async()=>{
  const {call,cloud,uploaded,advance}=setup()
  let resolveFirst,calls=0
  cloud.openapi.wxacode.getUnlimited=async()=>{calls++;if(calls===1)return new Promise(resolve=>{resolveFirst=resolve});return{buffer:png}}
  const first=call();await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await call()).error.code,'CODE_BUSY');assert.equal(calls,1)
  advance(120001)
  const recovered=await call();assert.equal(recovered.ok,true);assert.equal(calls,2)
  resolveFirst({buffer:png});assert.equal((await first).error.code,'CODE_BUSY')
  assert.equal(uploaded.length,1)
  const saved=await call();assert.equal(saved.data.reused,true);assert.equal(saved.data.fileID,recovered.data.fileID)
})
test('a database failure after upload remains retryable and uses a stable storage object path',async()=>{
  const {call,db,uploaded}=setup(),transaction=db.transaction;let failed=false
  db.transaction=fn=>transaction(tx=>fn({...tx,set:async(collection,id,row)=>{
    if(collection==='spot_codes'&&row.status==='ready'&&!failed){failed=true;throw new Error('temporary database error')}
    return tx.set(collection,id,row)
  }}))
  assert.equal((await call()).error.code,'CODE_GENERATION_FAILED')
  assert.equal((await call()).ok,true)
  assert.equal(uploaded.length,2);assert.equal(uploaded[0].cloudPath,uploaded[1].cloudPath)
  assert.equal((await call()).data.reused,true)
})
