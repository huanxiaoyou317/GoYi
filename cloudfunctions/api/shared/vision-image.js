const {fail}=require('./validation')
const {format}=require('./photo-image')

const MAX_BYTES=2*1024*1024
const MAX_PIXELS=25000000
const ALLOWED_FORMATS=new Set(['jpeg','png','webp'])

function isAnimatedPng(buffer){
  for(let offset=8;offset+12<=buffer.length;){
    const length=buffer.readUInt32BE(offset)
    const chunk=buffer.toString('ascii',offset+4,offset+8)
    offset+=length+12
    if(offset>buffer.length)return false
    if(['acTL','fcTL','fdAT'].includes(chunk))return true
    if(chunk==='IEND')return false
  }
  return false
}

async function normalizeImage(imageBase64,mime,log=()=>{},guide=false){
  if(typeof imageBase64!=='string'||!imageBase64){
    log('vision_image_reject',{reason:'empty_base64'})
    fail('VISION_IMAGE_INVALID')
  }
  if(mime!==undefined&&!['image/jpeg','image/png','image/webp'].includes(mime)){
    log('vision_image_reject',{reason:'bad_mime'})
    fail('VISION_IMAGE_INVALID')
  }
  const cleaned=imageBase64.replace(/\s+/g,'')
  if(!cleaned||cleaned.length>4*Math.ceil(MAX_BYTES/3)||!/^[A-Za-z0-9+/]+=*$/.test(cleaned)){
    log('vision_image_reject',{reason:'invalid_base64'})
    fail('VISION_IMAGE_INVALID')
  }
  const input=Buffer.from(cleaned,'base64')
  if(!input.length||input.length>MAX_BYTES){
    log('vision_image_reject',{reason:'size_out_of_range',bytes:input.length})
    fail('VISION_IMAGE_INVALID')
  }
  const detected=format(input)
  if(!ALLOWED_FORMATS.has(detected)){
    log('vision_image_reject',{reason:'unsupported_magic',detected:detected||'unknown'})
    fail('VISION_IMAGE_INVALID')
  }
  if(detected==='png'&&isAnimatedPng(input)){
    log('vision_image_reject',{reason:'animated_png'})
    fail('VISION_IMAGE_INVALID')
  }
  try{
    const sharp=require('sharp')
    const image=sharp(input,{failOn:'error',limitInputPixels:MAX_PIXELS})
    const metadata=await image.metadata()
    if(!ALLOWED_FORMATS.has(metadata.format)||(metadata.pages??1)!==1||
      !metadata.width||!metadata.height||metadata.width*metadata.height>MAX_PIXELS){
      log('vision_image_reject',{reason:'bad_metadata',format:metadata.format,pages:metadata.pages,w:metadata.width,h:metadata.height})
      fail('VISION_IMAGE_INVALID')
    }
    // Re-encode pixels after applying orientation. Sharp drops source metadata and trailing blocks.
    const edge=guide?1024:1600
    const output=await image.rotate().resize(edge,edge,{fit:'inside',withoutEnlargement:true})
      .flatten({background:'#ffffff'}).jpeg({quality:guide?80:85}).toBuffer()
    if(!output.length||output.length>MAX_BYTES){
      log('vision_image_reject',{reason:'output_size',bytes:output.length})
      fail('VISION_IMAGE_INVALID')
    }
    return output
  }catch(error){
    if(error?.safeCode)throw error
    log('vision_image_reject',{reason:'sharp_failed',message:String(error?.message||'').slice(0,120)})
    fail('VISION_IMAGE_INVALID')
  }
}

module.exports={normalizeImage,MAX_BYTES,MAX_PIXELS}
