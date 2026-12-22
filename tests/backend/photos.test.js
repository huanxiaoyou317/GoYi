const {test}=require('node:test')
const assert=require('node:assert/strict')
const crypto=require('node:crypto')
const sharp=require('../../cloudfunctions/api/node_modules/sharp')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const {normalize,MAX_BYTES,CHUNK_BYTES}=require('../../cloudfunctions/api/shared/photo-image')
const {createStorage,configuredStorage}=require('../../cloudfunctions/api/shared/photo-storage')
function setup(enabled=true){
  const db=memory(),objects=new Map(),signed=[],removed=[],epochs={}
  let stamp=1794844800000,seq=0
  const storage={reserve:async path=>'cloud://private/'+path,
    write:async(path,id,bytes)=>{objects.set(id,Buffer.from(bytes))},
    remove:async id=>{removed.push(id);objects.delete(id)},
    url:async(id,now)=>{signed.push(id);return{url:'https://private.example/photo?q-sign-time='+Math.floor(now/1000)+';'+(Math.floor(now/1000)+300),expiresAt:now+300000}}}
  storage.urls=async(ids,now)=>Promise.all(ids.map(async id=>{try{return await storage.url(id,now)}catch(_){return {url:'',expiresAt:0,error:'图片暂时无法读取'}}}))
  const api=createApi({db,appId:'app',now:()=>stamp,storage:enabled?storage:null})
  const call=async(action,data={},actor='alice',requestId)=>{
    const result=await api({action,data,requestId:requestId||'photo-request-'+(++seq),epoch:epochs[actor]||0},{APPID:'app',OPENID:actor})
    if(result.ok&&result.data.epoch!==undefined)epochs[actor]=result.data.epoch
    return result
  }
  const trip=async()=>{const result=await call('trip.create',{name:'旅行',city:'江门',startDate:'2026-11-18',days:[{items:[]}]});return result.data}
  const prepare=async(tripId,buffer,mime='image/png',requestId)=>{
    const r=await call('photo.prepare',{tripId,size:buffer.length,mime},'alice',requestId);assert.equal(r.ok,true,JSON.stringify(r));return r.data
  }
  const upload=async(tripId,buffer,mime='image/png')=>{
    const photo=await prepare(tripId,buffer,mime)
    for(let i=0;i<photo.totalParts;i++){const r=await call('photo.chunk',{id:photo.id,index:i,base64:buffer.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES).toString('base64')});assert.equal(r.ok,true,JSON.stringify(r))}
    return photo
  }
  return {db,objects,storage,signed,removed,call,trip,prepare,upload,advance:ms=>{stamp+=ms}}
}
const png=()=>sharp({create:{width:20,height:15,channels:3,background:'#417bab'}}).png().toBuffer()

test('photo storage stays disabled until deployment prerequisites are explicitly enabled',async()=>{
  assert.equal(configuredStorage({}),null)
  const s=setup(false),trip=await s.trip()
  assert.equal((await s.call('photo.prepare',{tripId:trip.id,size:50,mime:'image/png'})).error.code,'PHOTO_UNAVAILABLE')
  assert.equal((await s.call('photo.list',{tripId:trip.id})).error.code,'PHOTO_UNAVAILABLE')
})
test('real decoder verifies JPEG/PNG/WebP pixels, rejects corrupt or disguised inputs, and strips metadata',async()=>{
  for(const format of ['jpeg','png','webp']){
    const source=await sharp({create:{width:20,height:15,channels:3,background:'#417bab'}}).withMetadata({exif:{IFD0:{Artist:'private artist'}}}).toFormat(format).toBuffer()
    const result=await normalize(source,'image/'+format),meta=await sharp(result.buffer).metadata()
    assert.equal(result.mime,'image/webp');assert.equal(meta.format,'webp');assert.equal(meta.width,20);assert.equal(meta.height,15)
    assert.equal(meta.exif,undefined)
  }
  const image=await png()
  for(const [buffer,mime] of [[Buffer.from('<svg>text</svg>'),'image/png'],[image,'image/jpeg'],[image.subarray(0,40),'image/png'],[Buffer.from([255,216,255,0]),'image/jpeg'],[Buffer.alloc(MAX_BYTES+1),'image/png']])
    await assert.rejects(normalize(buffer,mime),{safeCode:'PHOTO_INVALID'})
})
test('multipart upload resumes exact bytes, is invisible before completion, and stores one sanitized photo',async()=>{
  const s=setup(),trip=await s.trip(),bytes=await sharp(crypto.randomBytes(350*350*3),{raw:{width:350,height:350,channels:3}}).png().toBuffer()
  assert.ok(bytes.length>CHUNK_BYTES)
  const photo=await s.prepare(trip.id,bytes,'image/png','prepare-resume-001')
  const first={id:photo.id,index:0,base64:bytes.subarray(0,CHUNK_BYTES).toString('base64')}
  assert.equal((await s.call('photo.chunk',first)).ok,true)
  assert.equal((await s.call('photo.chunk',first)).ok,true)
  assert.equal((await s.call('photo.chunk',{...first,base64:Buffer.alloc(CHUNK_BYTES).toString('base64')})).error.code,'IDEMPOTENCY_CONFLICT')
  assert.equal((await s.call('photo.list',{tripId:trip.id})).data.items.length,0)
  assert.equal((await s.call('photo.complete',{id:photo.id})).error.code,'PHOTO_INCOMPLETE')
  const resumed=await s.prepare(trip.id,bytes,'image/png','prepare-resume-001');assert.deepEqual(resumed.uploaded,[0])
  for(let i=1;i<photo.totalParts;i++)assert.equal((await s.call('photo.chunk',{id:photo.id,index:i,base64:bytes.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES).toString('base64')})).ok,true)
  assert.equal((await s.call('photo.complete',{id:photo.id})).ok,true)
  assert.equal((await s.call('photo.complete',{id:photo.id})).ok,true)
  assert.equal(s.objects.size,1)
  const list=(await s.call('photo.list',{tripId:trip.id})).data.items
  assert.equal(list.length,1);assert.equal(list[0].mime,'image/webp');assert.equal('fileID' in list[0],false)
  assert.equal((await s.db.list('photo_parts',{where:{photoId:photo.id},orderBy:[['_id','asc']],limit:30})).length,0)
})
test('photo inputs reject arbitrary file paths, malformed base64, mismatched length and forged identity',async()=>{
  const s=setup(),trip=await s.trip(),image=await png(),photo=await s.prepare(trip.id,image)
  for(const data of [{id:photo.id,index:0,base64:'!bad'},{id:photo.id,index:0,base64:'AA=='},{id:photo.id,index:20,base64:image.toString('base64')},{id:photo.id,index:0,base64:image.toString('base64'),fileID:'cloud://someone/file'}])
    assert.equal((await s.call('photo.chunk',data)).ok,false)
  assert.equal((await s.call('photo.chunk',{id:photo.id,index:0,base64:image.toString('base64')},'bob')).error.code,'NOT_FOUND')
  assert.equal((await s.call('photo.prepare',{tripId:trip.id,size:MAX_BYTES+1,mime:'image/png'})).ok,false)
  const bad=await s.upload(trip.id,Buffer.from([137,80,78,71,13,10,26,10]))
  assert.equal((await s.call('photo.complete',{id:bad.id})).error.code,'PHOTO_INVALID');assert.equal(s.objects.size,0)
})
test('20 photo quota is transactional, expired/removed uploads release slots and old requests cannot resurrect them',async()=>{
  const s=setup(),trip=await s.trip(),image=await png()
  const results=await Promise.all(Array.from({length:21},()=>s.call('photo.prepare',{tripId:trip.id,size:image.length,mime:'image/png'})))
  assert.equal(results.filter(r=>r.ok).length,20);assert.equal(results.filter(r=>!r.ok)[0].error.code,'QUOTA_EXCEEDED')
  const id=results[0].data.id
  assert.equal((await s.call('photo.delete',{id})).data.deleted,true)
  const replacement=await s.prepare(trip.id,image,'image/png','replacement-001')
  assert.ok(replacement.id)
  s.advance(31*60000)
  let cursor=''
  do{const r=await s.call('photo.cleanup',{tripId:trip.id,cursor});assert.equal(r.ok,true);cursor=r.data.nextCursor}while(cursor)
  assert.equal((await s.call('photo.complete',{id:replacement.id})).error.code,'PHOTO_EXPIRED')
  assert.equal((await s.call('photo.prepare',{tripId:trip.id,size:image.length,mime:'image/png'},'alice','replacement-001')).error.code,'PHOTO_EXPIRED')
  assert.ok(await s.prepare(trip.id,image))
})
test('private photos are readable only after independent sharing, and revocation during URL signing returns no URL',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id,await png())
  await s.call('photo.complete',{id:photo.id})
  const invite=(await s.call('invite.create',{tripId:trip.id})).data
  assert.equal((await s.call('invite.accept',{token:invite.token},'bob')).ok,true)
  assert.equal((await s.call('photo.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN');assert.equal(s.signed.length,0)
  await s.call('trip.updateSharing',{id:trip.id,expectedVersion:1,sharing:{bills:false,packing:false,photos:true}})
  assert.equal((await s.call('photo.list',{tripId:trip.id},'bob')).data.items.length,1)
  assert.equal((await s.call('photo.delete',{id:photo.id},'bob')).error.code,'NOT_FOUND')
  const sign=s.storage.url
  s.storage.url=async(...args)=>{await s.call('trip.updateSharing',{id:trip.id,expectedVersion:2,sharing:{bills:false,packing:false,photos:false}});return sign(...args)}
  assert.equal((await s.call('photo.list',{tripId:trip.id},'bob')).error.code,'FORBIDDEN')
})
test('deletion racing upload revokes visibility, records pending cleanup, and removes the late file',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id,await png())
  let release,started
  const begun=new Promise(r=>{started=r}),write=s.storage.write
  s.storage.write=async(...args)=>{started();await new Promise(r=>{release=r});return write(...args)}
  const pending=s.call('photo.complete',{id:photo.id});await begun
  const deleted=await s.call('photo.delete',{id:photo.id})
  assert.equal(deleted.data.cleanupPending,true);assert.equal((await s.call('photo.list',{tripId:trip.id})).data.items.length,0)
  release();assert.equal((await pending).error.code,'PHOTO_EXPIRED');assert.equal(s.objects.size,0)
  assert.equal((await s.call('photo.delete',{id:photo.id})).data.cleanupPending,false)
})
test('upload response loss and deletion failures retain known file intents for retry',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id,await png()),write=s.storage.write,remove=s.storage.remove
  let lost=true
  s.storage.write=async(...args)=>{await write(...args);if(lost){lost=false;throw new Error('write response lost')}}
  assert.equal((await s.call('photo.complete',{id:photo.id})).error.code,'INTERNAL_ERROR')
  assert.equal(s.objects.size,1);assert.equal((await s.call('photo.list',{tripId:trip.id})).data.items.length,0)
  assert.equal((await s.call('photo.complete',{id:photo.id})).error.code,'PHOTO_BUSY')
  s.advance(121000)
  assert.equal((await s.call('photo.complete',{id:photo.id})).ok,true);assert.equal(s.objects.size,1)
  s.storage.remove=async()=>{throw new Error('storage unavailable')}
  assert.equal((await s.call('photo.delete',{id:photo.id})).data.cleanupPending,true)
  assert.ok((await s.db.get('photos',photo.id)).fileID);assert.equal(s.objects.size,1)
  s.storage.remove=remove
  assert.equal((await s.call('photo.cleanup',{tripId:trip.id})).data.pending,false);assert.equal(s.objects.size,0)
})
test('trip deletion removes private objects in bounded pages; account clear includes photos and upload parts',async()=>{
  const s=setup(),trip=await s.trip(),image=await png()
  for(let i=0;i<6;i++){const photo=await s.upload(trip.id,image);await s.call('photo.complete',{id:photo.id})}
  const deleted=await s.call('trip.delete',{id:trip.id,expectedVersion:1})
  assert.equal(deleted.data.cleanupPending,true);assert.equal(s.objects.size,1)
  assert.equal((await s.call('photo.list',{tripId:trip.id})).error.code,'NOT_FOUND')
  assert.equal((await s.call('photo.cleanup',{tripId:trip.id,cursor:deleted.data.cleanupCursor})).data.pending,false)
  assert.equal(s.objects.size,0)
  const second=await s.trip(),pending=await s.upload(second.id,image),ready=await s.upload(second.id,image)
  await s.call('photo.complete',{id:ready.id})
  for(let i=0;i<80;i++){const r=await s.call('user.clear',{},'alice','clear-photos-001');assert.equal(r.ok,true,JSON.stringify(r));if(!r.data.pending)break}
  assert.equal(s.objects.size,0)
  assert.equal((await s.db.list('photo_parts',{where:{tripId:second.id},orderBy:[['_id','asc']],limit:50})).length,0)
  assert.equal((await s.db.get('photos',pending.id)).status,'deleted')
})
test('storage adapter checks actual results and rejects unsigned or overlong download URLs',async()=>{
  let list,code='SUCCESS',url='https://private.example/file?q-sign-time=1000;1300'
  const storage=createStorage({getUploadMetadata:async()=>({data:{fileId:'cloud://private/file'}}),uploadFile:async()=>({fileID:'cloud://private/file'}),deleteFile:async()=>({fileList:[{code}]}),getTempFileURL:async args=>{list=args.fileList;return{fileList:[{fileID:'cloud://private/file',code,tempFileURL:url}]}}})
  assert.equal(await storage.reserve('path'),'cloud://private/file')
  await storage.write('path','cloud://private/file',Buffer.from('x'))
  assert.equal((await storage.urls(['cloud://private/file'],1000000))[0].expiresAt,1300000)
  assert.equal(list[0].maxAge,300);assert.equal(list[0].urlType,'COS_URL')
  for(const bad of ['https://private.example/unsigned','https://private.example/file?q-sign-time=1000;1400','http://private.example/file?q-sign-time=1000;1300']){url=bad;assert.equal((await storage.urls(['cloud://private/file'],1000000))[0].url,'')}
  code='STORAGE_FILE_NONEXIST';await assert.rejects(storage.remove('cloud://private/file'),{safeCode:'PHOTO_STORAGE_FAILED'})
})
test('account clear blocks on in-flight photos, stays private, and resumes after the bounded worker lease',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id,await png())
  let release,started
  const begun=new Promise(r=>{started=r}),write=s.storage.write
  s.storage.write=async(...args)=>{started();await new Promise(r=>{release=r});return write(...args)}
  const uploading=s.call('photo.complete',{id:photo.id});await begun
  let blocked=false
  for(let i=0;i<20;i++){const r=await s.call('user.clear',{},'alice','clear-inflight-photo');if(!r.ok){assert.equal(r.error.code,'PHOTO_CLEANUP_PENDING');blocked=true;break}}
  assert.equal(blocked,true)
  assert.equal((await s.call('photo.list',{tripId:trip.id})).error.code,'DATA_CLEARING')
  release();assert.equal((await uploading).error.code,'DATA_CLEARING')
  s.advance(121000)
  let finished=false
  for(let i=0;i<40;i++){const r=await s.call('user.clear',{},'alice','clear-inflight-photo');assert.equal(r.ok,true);if(!r.data.pending){finished=true;break}}
  assert.equal(finished,true);assert.equal(s.objects.size,0)
})
test('failed trip cleanup persists on the server and foreground sweep retries it after the original page is gone',async()=>{
  const s=setup(),trip=await s.trip(),photo=await s.upload(trip.id,await png())
  await s.call('photo.complete',{id:photo.id})
  const remove=s.storage.remove;s.storage.remove=async()=>{throw new Error('offline')}
  const deleted=await s.call('trip.delete',{id:trip.id,expectedVersion:1})
  assert.equal(deleted.data.cleanupPending,true);assert.ok(await s.db.get('photo_cleanup_jobs',trip.id))
  assert.equal((await s.call('photo.sweep',{},'bob')).data.pending,false);assert.equal(s.objects.size,1)
  s.storage.remove=remove
  assert.equal((await s.call('photo.sweep')).data.pending,false);assert.equal(s.objects.size,0)
  assert.equal(await s.db.get('photo_cleanup_jobs',trip.id),null)
})
test('a single unavailable photo does not hide the rest or remove the owner delete action',async()=>{
  const s=setup(),trip=await s.trip()
  for(let i=0;i<2;i++){const photo=await s.upload(trip.id,await png());await s.call('photo.complete',{id:photo.id})}
  const url=s.storage.url;let calls=0
  s.storage.url=async(...args)=>{if(++calls===1)throw new Error('missing object');return url(...args)}
  const result=await s.call('photo.list',{tripId:trip.id})
  assert.equal(result.ok,true);assert.equal(result.data.items.length,2)
  assert.equal(result.data.items.filter(i=>i.url).length,1)
  const missing=result.data.items.find(i=>!i.url);assert.ok(missing.error)
  assert.equal((await s.call('photo.delete',{id:missing.id})).data.deleted,true)
})

test('a cleanup job for one deleted photo preserves the other photos in a live trip',async()=>{
  const s=setup(),trip=await s.trip(),photos=[]
  for(let i=0;i<2;i++){const p=await s.upload(trip.id,await png());await s.call('photo.complete',{id:p.id});photos.push(p)}
  await s.call('photo.delete',{id:photos[0].id})
  assert.equal((await s.call('photo.sweep')).data.pending,false)
  const list=(await s.call('photo.list',{tripId:trip.id})).data.items
  assert.equal(list.length,1);assert.equal(list[0].id,photos[1].id);assert.equal(s.objects.size,1)
})
