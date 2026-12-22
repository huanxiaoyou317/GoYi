const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const sharp=require('../../cloudfunctions/api/node_modules/sharp')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')
const root=path.resolve(__dirname,'../../miniprogram'),event=data=>({currentTarget:{dataset:data}})
const settle=()=>new Promise(resolve=>setImmediate(resolve))
async function setup(){
  const values=new Map(),files=new Map(),objects=new Map(),calls=[],modals=[],previews=[],native=[];let seq=0,stamp=1794844800000
  const storage={reserve:async p=>'cloud://private/'+p,write:async(p,id,b)=>objects.set(id,Buffer.from(b)),remove:async id=>objects.delete(id),urls:async(ids,now)=>ids.map(id=>({url:'https://private.example/'+encodeURIComponent(id)+'?q-sign-time='+now,expiresAt:now+300000}))}
  const api=createApi({db:memory(),appId:'photo-flow',now:()=>++stamp,storage}),h={actor:'alice',selected:[],offline:false,hold:'',failAfter:'',objects,files,values,calls,modals,previews,native}
  h.direct=async(action,data={},actor=h.actor)=>{
    const result=await api({action,data,requestId:'photo-direct-'+(++seq)},{APPID:'photo-flow',OPENID:actor})
    assert.equal(result.ok,true,JSON.stringify(result));return result.data
  }
  const wx={getStorageSync:k=>structuredClone(values.get(k)||''),setStorageSync:(k,v)=>values.set(k,structuredClone(v)),removeStorageSync:k=>values.delete(k),getStorageInfoSync:()=>({keys:[...values.keys()]}),
    hideShareMenu(){},showModal:o=>modals.push(o),previewImage:o=>previews.push(o),
    cloud:{callFunction:async({data})=>{
      calls.push(structuredClone(data));if(h.offline)throw new Error('offline')
      const result=await api(data,{APPID:'photo-flow',OPENID:h.actor})
      if(h.hold===data.action){h.hold='';await new Promise(resolve=>{h.release=resolve})}
      if(h.failAfter===data.action){h.failAfter='';throw new Error('network response lost')}
      return {result}
    }},
    chooseMedia:o=>{native.push({method:'choose',count:o.count,mediaType:o.mediaType,sourceType:o.sourceType});o.success({tempFiles:h.selected})},
    getImageInfo:o=>sharp(files.get(o.src)).metadata().then(m=>o.success({type:m.format,width:m.width,height:m.height}),e=>o.fail({errMsg:e.message})),
    compressImage:o=>{native.push({method:'compress',quality:o.quality});sharp(files.get(o.src)).resize({width:o.compressedWidth,height:o.compressedHeight,fit:'inside',withoutEnlargement:true}).toBuffer().then(bytes=>{const name='compressed-'+o.src;files.set(name,bytes);o.success({tempFilePath:name})},e=>o.fail({errMsg:e.message}))},
    getFileSystemManager:()=>({getFileInfo:o=>{if(h.holdFile){h.holdFile=false;h.releaseFile=()=>o.fail({errMsg:'file no longer available'})}else o.success({size:files.get(o.filePath).length})},readFile:o=>o.success({data:files.get(o.filePath).subarray(o.position,o.position+o.length).toString('base64')})})
  }
  global.wx=wx
  for(const file of Object.keys(require.cache))if(file.startsWith(path.join(root,'services')+path.sep))delete require.cache[file]
  h.user=require(path.join(root,'services/user'));h.photos=require(path.join(root,'services/photos'))
  h.trip=await require(path.join(root,'services/trips')).create({name:'三图相册',city:'江门',startDate:'2026-11-18',days:[{items:[]}]},'photo-trip-create')
  for(const format of ['jpeg','png','webp'])files.set(format,await sharp({create:{width:32,height:24,channels:3,background:'#417bab'}}).withMetadata({exif:{IFD0:{Artist:'private author'}}}).toFormat(format).toBuffer())
  h.page=async()=>{
    const filename=path.join(root,'pages/photos/photos.js');let definition
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx,require:name=>require(path.resolve(path.dirname(filename),name))})
    const p=Object.assign({},definition,{data:structuredClone(definition.data),progress:[],setData(value){Object.assign(this.data,value);if(value.uploads)this.progress.push(...value.uploads.map(i=>i.progress))}})
    p.onLoad({id:h.trip.id});await p.onShow();return p
  }
  return h
}
const selected=(...formats)=>formats.map(tempFilePath=>({tempFilePath,fileType:'image'}))

test('three formats upload through the actual page and decoder, reopen in order, preview together and delete only after confirmation',async()=>{
  const h=await setup(),p=await h.page();h.selected=[...selected('jpeg','png','webp'),{tempFilePath:'video',fileType:'video'}]
  await p.choose();assert.equal(p.data.items.length,3);assert.equal(h.objects.size,3);assert.equal(p.queue.length,0);assert.equal(p.data.uploads.length,0)
  assert.match(p.data.operationError,/跳过/);assert.ok(p.progress.includes(100));assert.ok(p.progress.some(n=>n>0&&n<100))
  assert.equal(h.native[0].count,9);assert.deepEqual(Array.from(h.native[0].mediaType),['image']);assert.deepEqual(Array.from(h.native[0].sourceType),['album','camera'])
  assert.equal(h.native.filter(c=>c.method==='compress').length,3)
  for(const bytes of h.objects.values()){const meta=await sharp(bytes).metadata();assert.equal(meta.format,'webp');assert.equal(meta.exif,undefined);assert.equal(meta.width,32)}
  assert.ok(p.data.items.every((x,i,all)=>i===0||all[i-1].createdAt>=x.createdAt))
  p.onUnload();const reopened=await h.page();assert.equal(reopened.data.items.length,3)
  const id=reopened.data.items[1].id;await reopened.preview(event({id}));assert.equal(h.previews.length,1);assert.equal(h.previews[0].urls.length,3)
  assert.equal(h.previews[0].current,reopened.data.items[1].url)
  reopened.remove(event({id}));await h.modals.at(-1).success({confirm:false});assert.equal(h.objects.size,3)
  reopened.remove(event({id}));await h.modals.at(-1).success({confirm:true});assert.equal(reopened.data.items.length,2);assert.equal(h.objects.size,2)
  assert.equal(reopened.data.uploads.length,0);assert.equal(JSON.stringify([...h.values.values()]).includes('private.example'),false)
  h.offline=true;await reopened.load();assert.equal(reopened.data.items.length,0);assert.match(reopened.data.error,/联网/)
})

test('a lost chunk response retries only the failed file and failed local previews disappear while permission is unknown',async()=>{
  const h=await setup(),p=await h.page();h.selected=selected('png','webp');h.failAfter='photo.chunk'
  await p.choose();assert.equal(p.data.items.length,1);assert.equal(p.queue.length,1);assert.equal(p.queue[0].status,'上传未完成')
  const key=p.queue[0].key,id=p.queue[0].photoId
  h.offline=true;await p.load();assert.equal(p.data.trip,null);assert.equal(p.data.uploads.length,0)
  const count=h.calls.length;await p.retry(event({key}));assert.equal(h.calls.length,count)
  h.offline=false;await p.load();assert.equal(p.data.uploads.length,1);await p.retry(event({key}))
  assert.equal(p.data.items.length,2);assert.equal(h.objects.size,2);assert.equal(p.queue.length,0)
  assert.ok(p.data.items.some(i=>i.id===id));assert.equal(new Set(h.calls.filter(c=>c.action==='photo.prepare'&&c.requestId===key).map(c=>c.requestId)).size,1)
  h.selected=selected('jpeg');h.failAfter='photo.complete';await p.choose();assert.equal(p.queue.length,1)
  await p.removePending(event({key:p.queue[0].key}));assert.equal(p.data.items.length,2);assert.equal(h.objects.size,2);assert.equal(p.data.uploads.length,0)
})

test('photo sharing is independent and revocation clears viewer previews without allowing uploads or deletion',async()=>{
  const h=await setup(),owner=await h.page();h.selected=selected('png');await owner.choose()
  const invitation=await h.direct('invite.create',{tripId:h.trip.id});await h.direct('invite.accept',{token:invitation.token},'bob')
  h.actor='bob';await h.user.me(true);let viewer=await h.page();assert.equal(viewer.data.items.length,0);assert.ok(viewer.data.error)
  await h.direct('trip.updateSharing',{id:h.trip.id,expectedVersion:1,sharing:{bills:false,packing:false,photos:true}},'alice')
  viewer=await h.page();assert.equal(viewer.data.items.length,1);assert.equal(viewer.data.trip.role,'viewer')
  const count=h.calls.length;await viewer.choose();viewer.remove(event({id:viewer.data.items[0].id}));assert.equal(h.calls.length,count);assert.equal(h.modals.length,0)
  await h.direct('trip.updateSharing',{id:h.trip.id,expectedVersion:2,sharing:{bills:false,packing:false,photos:false}},'alice')
  await viewer.preview(event({id:viewer.data.items[0].id}));assert.equal(h.previews.length,0);assert.equal(viewer.data.items.length,0);assert.equal(viewer.data.uploads.length,0)
})

test('selection stops at 20 saved photos and never prepares the skipped files',async()=>{
  const h=await setup(),p=await h.page();h.selected=Array.from({length:9},()=>selected('png')[0])
  await p.choose();await p.choose();await p.choose()
  assert.equal(p.data.items.length,20);assert.equal(h.objects.size,20);assert.match(p.data.operationError,/20/)
  assert.equal(h.calls.filter(c=>c.action==='photo.prepare').length,20)
  const choices=h.native.filter(c=>c.method==='choose').length;await p.choose();assert.equal(h.native.filter(c=>c.method==='choose').length,choices)
})

test('leaving during upload cancels the unseen photo and never updates an unloaded page',async()=>{
  const h=await setup(),p=await h.page();h.selected=selected('png');h.hold='photo.prepare'
  const pending=p.choose();while(!h.release)await settle()
  p.onUnload();assert.equal(p.data.uploads.length,0);p.setData=()=>{throw new Error('unloaded page write')};h.release();await pending
  assert.equal((await h.direct('photo.list',{tripId:h.trip.id})).items.length,0);assert.equal(h.objects.size,0)
})

test('late native file failure and delete response do not write to unloaded pages',async()=>{
  const h=await setup();let p=await h.page();h.selected=selected('png');h.holdFile=true
  const choosing=p.choose();while(!h.releaseFile)await settle()
  p.onUnload();p.setData=()=>{throw new Error('unloaded file callback')};h.releaseFile();await choosing
  p=await h.page();await p.choose();h.hold='photo.delete';h.failAfter='photo.delete'
  p.remove(event({id:p.data.items[0].id}));const removing=h.modals.at(-1).success({confirm:true});await settle();assert.equal(typeof h.release,'function')
  p.onUnload();p.setData=()=>{throw new Error('unloaded delete callback')};h.release();await removing
  assert.equal((await h.direct('photo.list',{tripId:h.trip.id})).items.length,0)
})
