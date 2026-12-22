const request=require('./request')
const user=require('./user')
const MAX_BYTES=5*1024*1024
async function call(action,data={},id){await user.me();return request.call('photo.'+action,data,id)}
function native(target,method,args){return new Promise((resolve,reject)=>target[method]({...args,success:resolve,fail:e=>reject(Object.assign(new Error(e.errMsg||'无法读取图片'),{cancelled:/cancel/i.test(e.errMsg||'')}))}))}
async function choose(){return (await native(wx,'chooseMedia',{count:9,mediaType:['image'],sourceType:['album','camera'],sizeType:['compressed']})).tempFiles}
async function file(source){
  let path=source.tempFilePath
  if(source.fileType&&source.fileType!=='image')throw request.error('PHOTO_INVALID')
  let info=await native(wx,'getImageInfo',{src:path})
  if(!['jpeg','jpg','png','webp'].includes(info.type))throw request.error('PHOTO_INVALID')
  const ratio=Math.min(1,2560/Math.max(info.width,info.height))
  try{path=(await native(wx,'compressImage',{src:path,quality:80,compressedWidth:Math.max(1,Math.round(info.width*ratio)),compressedHeight:Math.max(1,Math.round(info.height*ratio))})).tempFilePath}
  catch(_){/* chooseMedia already requested compression; server normalizes PNG/WebP too. */}
  info=await native(wx,'getImageInfo',{src:path})
  const meta=await native(wx.getFileSystemManager(),'getFileInfo',{filePath:path})
  if(!['jpeg','jpg','png','webp'].includes(info.type)||!meta.size||meta.size>MAX_BYTES)throw request.error('PHOTO_INVALID')
  return {key:request.newRequestId(),path,size:meta.size,mime:'image/'+(info.type==='jpg'?'jpeg':info.type),progress:0,status:'等待上传',error:''}
}
const preparation=(item,tripId)=>({tripId,size:item.size,mime:item.mime})
async function cancel(item,tripId){
  item.cancelRequested=true
  if(!item.photoId&&item.prepareAttempted){
    try{item.photoId=(await call('prepare',preparation(item,tripId),item.key)).id}
    catch(e){if(!['PHOTO_EXPIRED','NOT_FOUND'].includes(e.code))throw e}
  }
  if(item.photoId)await call('delete',{id:item.photoId})
  item.cancelled=true
}
async function upload(item,tripId,progress,active){
  const check=()=>{if(!active())throw request.error('PHOTO_PAUSED')}
  check()
  if(item.cancelRequested){await cancel(item,tripId);item.photoId='';item.key=request.newRequestId();item.cancelled=false;item.cancelRequested=false;item.prepareAttempted=false}
  try{
    check();item.prepareAttempted=true
    const prepared=await call('prepare',preparation(item,tripId),item.key)
    item.photoId=prepared.id;check()
    if(prepared.status!=='ready'){
      const done=new Set(prepared.uploaded)
      for(let index=0;index<prepared.totalParts;index++){
        check()
        if(!done.has(index)){
          const part=await native(wx.getFileSystemManager(),'readFile',{filePath:item.path,encoding:'base64',position:index*prepared.chunkSize,length:Math.min(prepared.chunkSize,item.size-index*prepared.chunkSize)})
          check();await call('chunk',{id:item.photoId,index,base64:part.data})
          done.add(index)
        }
        progress(Math.floor(done.size/prepared.totalParts*90),'上传中')
      }
    }
    check();progress(90,'正在校验图片')
    const result=await call('complete',{id:item.photoId})
    check();progress(100,'已保存')
    return result
  }finally{
    if(!active()){
      item.cancelRequested=true
      try{await cancel(item,tripId)}catch(_){/* Keep the original request for an explicit retry. */}
    }
  }
}
// ponytail: at most 10 foreground calls; a scheduler is needed for cleanup without a returning user.
async function cleanup(tripId,cursor=''){
  for(let page=0;page<10;page++){
    const result=await call('cleanup',{tripId,cursor})
    if(result.pending)return {pending:true}
    cursor=result.nextCursor||''
    if(!cursor&&!result.more)return {pending:false}
  }
  return {pending:true}
}
async function sweep(){
  for(let page=0;page<10;page++){
    const result=await call('sweep')
    if(!result.pending||result.waiting)return result
  }
  return {pending:true}
}
module.exports={call,choose,file,upload,cancel,cleanup,sweep}
