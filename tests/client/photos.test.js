const {test}=require('node:test')
const assert=require('node:assert/strict')
const sharp=require('../../cloudfunctions/api/node_modules/sharp')
const crypto=require('node:crypto')
const {memory}=require('../backend/memory')
const {createApi}=require('../../cloudfunctions/api/core')
const files=new Map(),values=new Map(),objects=new Map(),requests=[],nativeCalls=[]
const storage={reserve:async p=>'cloud://test/'+p,write:async(p,id,b)=>objects.set(id,Buffer.from(b)),remove:async id=>objects.delete(id),url:async(id,now)=>({url:'https://private.example/image',expiresAt:now+300000})}
storage.urls=async(ids,now)=>Promise.all(ids.map(id=>storage.url(id,now)))
const db=memory(),api=createApi({db,appId:'app',storage})
let transport=async args=>{requests.push(args.data);return{result:await api(args.data,{APPID:'app',OPENID:'alice'})}}
const fs={getFileInfo:o=>o.success({size:files.get(o.filePath).length}),readFile:o=>{nativeCalls.push(['read',o.position,o.length]);o.success({data:files.get(o.filePath).subarray(o.position,o.position+o.length).toString('base64')})}}
global.wx={getStorageSync:k=>values.get(k)||'',setStorageSync:(k,v)=>values.set(k,v),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),cloud:{callFunction:args=>transport(args)},
  getFileSystemManager:()=>fs,chooseMedia:o=>{nativeCalls.push(['choose',o.count,o.mediaType,o.sizeType]);o.success({tempFiles:[{tempFilePath:'source',fileType:'image'}]})},
  getImageInfo:async o=>{const m=await sharp(files.get(o.src)).metadata();o.success({type:m.format,width:m.width,height:m.height})},
  compressImage:o=>{nativeCalls.push(['compress',o.quality,o.compressedWidth,o.compressedHeight]);files.set('compressed-'+o.src,files.get(o.src));o.success({tempFilePath:'compressed-'+o.src})}}
const photos=require('../../miniprogram/services/photos')
const trips=require('../../miniprogram/services/trips')
const route={name:'相册测试',city:'江门',startDate:'2026-11-18',days:[{items:[]}]}

test('native selection requests compressed images only; each file is validated before upload',async()=>{
  files.set('source',await sharp({create:{width:20,height:10,channels:3,background:'blue'}}).png().toBuffer())
  const chosen=await photos.choose(),file=await photos.file(chosen[0])
  assert.deepEqual(nativeCalls[0],['choose',9,['image'],['compressed']])
  assert.equal(nativeCalls[1][0],'compress');assert.equal(file.mime,'image/png');assert.equal(file.path,'compressed-source')
  await assert.rejects(photos.file({tempFilePath:'source',fileType:'video'}),{code:'PHOTO_INVALID'})
  const original=fs.getFileInfo;fs.getFileInfo=o=>o.success({size:5*1024*1024+1})
  await assert.rejects(photos.file(chosen[0]),{code:'PHOTO_INVALID'});fs.getFileInfo=original
  assert.equal(requests.length,0)
})
test('client uploads actual image bytes; lost prepare/chunk/complete responses resume one photo without local album cache',async()=>{
  files.set('large',await sharp(crypto.randomBytes(350*350*3),{raw:{width:350,height:350,channels:3}}).png().toBuffer())
  const trip=await trips.create(route,'photos-trip-001'),file=await photos.file({tempFilePath:'large'}),direct=transport,lost=new Set(),progress=[]
  transport=async args=>{const result=await direct(args),action=args.data.action;if(['photo.prepare','photo.chunk','photo.complete'].includes(action)&&!lost.has(action)){lost.add(action);throw new Error('network response lost')}return result}
  for(let i=0;i<3;i++)await assert.rejects(photos.upload(file,trip.id,(percent)=>progress.push(percent),()=>true),{code:'NETWORK_ERROR'})
  const result=await photos.upload(file,trip.id,p=>progress.push(p),()=>true)
  assert.equal(result.status,'ready');assert.equal(progress[progress.length-1],100);assert.equal(objects.size,1)
  const prepared=requests.filter(r=>r.action==='photo.prepare');assert.equal(new Set(prepared.map(r=>r.requestId)).size,1)
  assert.equal((await photos.call('list',{tripId:trip.id})).items.length,1)
  assert.equal([...values.keys()].some(k=>k.includes('photo')),false)
  transport=direct
})
test('leaving while preparation is in flight resolves its ID and cancels it instead of completing an unseen upload',async()=>{
  const trip=await trips.create(route,'photos-trip-002'),file=await photos.file({tempFilePath:'source'}),direct=transport
  let release,started,active=true
  const begun=new Promise(r=>{started=r})
  transport=async args=>{const result=await direct(args);if(args.data.action==='photo.prepare'){started();await new Promise(r=>{release=r})}return result}
  const pending=photos.upload(file,trip.id,()=>{},()=>active)
  await begun;active=false;release()
  await assert.rejects(pending,{code:'PHOTO_PAUSED'});transport=direct
  assert.equal(file.cancelled,true);assert.equal((await photos.call('list',{tripId:trip.id})).items.length,0)
  const result=await photos.upload(file,trip.id,()=>{},()=>true)
  assert.equal(result.status,'ready');assert.equal((await photos.call('list',{tripId:trip.id})).items.length,1)
})
test('pending cleanup stops after one page even if a next cursor exists, rather than polling a live upload forever',async()=>{
  const direct=transport;let calls=0
  transport=async args=>{calls++;return{result:{ok:true,data:{pending:true,nextCursor:'next-page'}}}}
  assert.equal((await photos.cleanup('trip')).pending,true);assert.equal(calls,1)
  transport=direct
})

test('foreground cleanup advances child batches, stops on waiting and caps work before returning a retryable state',async()=>{
  const direct=transport;let calls=0
  try{
    transport=async()=>({result:{ok:true,data:{pending:false,nextCursor:null,more:++calls<3}}})
    assert.equal((await photos.cleanup('trip')).pending,false);assert.equal(calls,3)
    calls=0;transport=async()=>{calls++;return{result:{ok:true,data:{pending:false,more:true}}}}
    assert.equal((await photos.cleanup('trip')).pending,true);assert.equal(calls,10)
    calls=0;transport=async()=>({result:{ok:true,data:{pending:++calls<3,waiting:false}}})
    assert.equal((await photos.sweep()).pending,false);assert.equal(calls,3)
    calls=0;transport=async()=>{calls++;return{result:{ok:true,data:{pending:true,waiting:true}}}}
    assert.equal((await photos.sweep()).pending,true);assert.equal(calls,1)
    calls=0;transport=async()=>{calls++;return{result:{ok:true,data:{pending:true,waiting:false}}}}
    assert.equal((await photos.sweep()).pending,true);assert.equal(calls,10)
  }finally{transport=direct}
})

test('real trip client follows cleanup batches through child records and photos and removes the deleted route cache',async()=>{
  const trip=await trips.create(route,'photos-delete-trip'),file=await photos.file({tempFilePath:'source'})
  await photos.upload(file,trip.id,()=>{},()=>true)
  const size=objects.size
  for(let i=0;i<43;i++)db.put('bills','batch-'+i,{tripId:trip.id,note:'delete this'})
  const result=await trips.remove(trip,'photos-delete-request')
  assert.equal(result.deleted,true);assert.equal(result.cleanupPending,false)
  assert.equal(objects.size,size-1)
  assert.equal((await db.list('bills',{where:{tripId:trip.id},orderBy:[['_id','asc']],limit:100})).length,0)
  assert.equal(require('../../miniprogram/services/cache').get(trip.id),undefined)
  assert.equal(await db.get('photo_cleanup_jobs',trip.id),null)
  const remove=storage.remove;storage.remove=async()=>{throw new Error('already removed; must not delete twice')}
  try{
    assert.equal((await photos.cleanup(trip.id)).pending,false)
    assert.equal((await trips.remove(trip,'photos-delete-request')).cleanupPending,false)
  }finally{storage.remove=remove}
})
