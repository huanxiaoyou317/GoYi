const request=require('./request')
const user=require('./user')

const MAX_BYTES=2*1024*1024
const TARGET_BYTES=450*1024
const TARGET_EDGE=1024
const MAX_PIXELS=25000000
const MIME_TYPES={jpeg:'image/jpeg',jpg:'image/jpeg',png:'image/png',webp:'image/webp'}

function native(target,method,options){
  return new Promise((resolve,reject)=>target[method]({...options,success:resolve,fail:reject}))
}

async function imageInfo(path){
  const info=await native(wx,'getImageInfo',{src:path})
  const kind=String(info.type||'').toLowerCase()
  const mime=Object.prototype.hasOwnProperty.call(MIME_TYPES,kind)?MIME_TYPES[kind]:''
  if(!mime||!Number.isFinite(info.width)||!Number.isFinite(info.height)||info.width<1||info.height<1)
    throw request.error('VISION_IMAGE_INVALID')
  return {...info,mime}
}

async function resizeWithOffscreenCanvas(src,origWidth,origHeight,maxEdge=1600,quality=0.85){
  if(typeof wx.createOffscreenCanvas!=='function'||typeof wx.canvasToTempFilePath!=='function')return null
  const ratio=Math.min(1,maxEdge/Math.max(origWidth,origHeight))
  const width=Math.max(1,Math.round(origWidth*ratio))
  const height=Math.max(1,Math.round(origHeight*ratio))
  const canvas=wx.createOffscreenCanvas({type:'2d',width,height})
  const ctx=canvas.getContext('2d')
  if(!ctx||typeof canvas.createImage!=='function')return null
  const img=canvas.createImage()
  await new Promise((resolve,reject)=>{
    img.onload=resolve
    img.onerror=reject
    img.src=src
  })
  ctx.fillStyle='#ffffff'
  ctx.fillRect(0,0,width,height)
  ctx.drawImage(img,0,0,width,height)
  const out=await native(wx,'canvasToTempFilePath',{canvas,x:0,y:0,width,height,destWidth:width,destHeight:height,fileType:'jpg',quality})
  return out?.tempFilePath||null
}

async function choose(sourceType){
  if(!['camera','album'].includes(sourceType))throw request.error('VISION_IMAGE_INVALID')
  if(typeof wx.chooseMedia!=='function')throw request.error('VISION_DEVICE_UNAVAILABLE')
  let media
  try{
    media=await native(wx,'chooseMedia',{count:1,mediaType:['image'],sourceType:[sourceType],sizeType:['compressed']})
  }catch(error){
    if(/cancel/i.test(error?.errMsg||''))return null
    throw request.error('VISION_PICK_FAILED')
  }
  const source=media?.tempFiles?.[0]
  if(!source?.tempFilePath||(source.fileType&&source.fileType!=='image'))throw request.error('VISION_IMAGE_INVALID')
  try{
    const path=source.tempFilePath
    const fs=wx.getFileSystemManager()
    const inspect=async (src,fallbackSize)=>{
      const info=await imageInfo(src)
      let size=Number.isSafeInteger(fallbackSize)&&fallbackSize>0?fallbackSize:0
      try{
        const meta=await native(fs,'getFileInfo',{filePath:src})
        if(Number.isSafeInteger(meta?.size)&&meta.size>0)size=meta.size
      }catch(_){}
      if(!size){
        try{
          const raw=await native(fs,'readFile',{filePath:src})
          if(raw?.data&&typeof raw.data.byteLength==='number')size=raw.data.byteLength
        }catch(_){}
      }
      return {path:src,mime:info.mime,width:info.width,height:info.height,size}
    }
    const original=await inspect(path,source.size)
    const usable=item=>Number.isSafeInteger(item.size)&&item.size>0&&item.size<=MAX_BYTES&&item.width*item.height<=MAX_PIXELS
    const compact=item=>usable(item)&&item.size<=TARGET_BYTES&&Math.max(item.width,item.height)<=TARGET_EDGE
    if(compact(original))return original
    let best=usable(original)?original:null
    const pickBetter=item=>{if(usable(item)&&(!best||item.size<best.size))best=item}
    for(const [edge,quality] of [[1024,78],[960,68],[800,58],[640,48]]){
      const ratio=Math.min(1,edge/Math.max(original.width,original.height))
      for(const opts of [
        {src:path,quality,compressedWidth:Math.max(1,Math.round(original.width*ratio)),compressedHeight:Math.max(1,Math.round(original.height*ratio))},
        {src:path,quality}
      ]){
        try{
          const compressed=await native(wx,'compressImage',opts)
          const item=await inspect(compressed.tempFilePath)
          if(compact(item))return item
          pickBetter(item)
        }catch(_){}
      }
    }
    for(const [edge,q] of [[1024,0.76],[960,0.65],[768,0.55],[640,0.45]]){
      try{
        const outPath=await resizeWithOffscreenCanvas(path,original.width,original.height,edge,q)
        if(outPath){
          const item=await inspect(outPath)
          if(compact(item))return item
          pickBetter(item)
        }
      }catch(_){}
    }
    if(best)return best
  }catch(_){/* Surface a fixed, local-friendly error below. */}
  throw request.error('VISION_IMAGE_INVALID')
}

async function guide(photo,id,active,cache={},onUpload=()=>{}){
  if(!active())throw request.error('VISION_CANCELLED')
  if(!Number.isSafeInteger(photo.size)||photo.size<1||photo.size>MAX_BYTES)throw request.error('VISION_IMAGE_INVALID')
  let imageBase64
  try{
    const result=await native(wx.getFileSystemManager(),'readFile',{
      filePath:photo.path,encoding:'base64',position:0,length:photo.size
    })
    imageBase64=typeof result?.data==='string'?result.data.replace(/\s+/g,''):''
    if(!imageBase64||imageBase64.length>4*Math.ceil(MAX_BYTES/3))throw new Error()
  }catch(_){throw request.error('VISION_IMAGE_INVALID')}
  if(!active())throw request.error('VISION_CANCELLED')
  await user.me()
  if(!active())throw request.error('VISION_CANCELLED')
  const session=user.sessionKey()
  if(session&&cache.session===session&&cache.bytes===imageBase64&&cache.mime===photo.mime)return cache.result
  onUpload()
  const result=await request.call('guide.recognize',{imageBase64,mime:photo.mime},id)
  // One exact match, private to this page. Never persist the photo or expose it via setData.
  if(active()&&session&&result?.scope==='jiangmen'&&result.message){
    Object.assign(cache,{session,bytes:imageBase64,mime:photo.mime,result})
  }
  return result
}

module.exports={choose,guide,MAX_BYTES,TARGET_BYTES,MAX_PIXELS}
