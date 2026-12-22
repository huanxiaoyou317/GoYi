const {fail}=require('./validation')
const MAX_BYTES=5*1024*1024,CHUNK_BYTES=256*1024
function format(buffer){
  if(buffer.subarray(0,3).equals(Buffer.from([255,216,255])))return 'jpeg'
  if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png'
  if(buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return 'webp'
  return ''
}
async function normalize(buffer,mime){
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>MAX_BYTES||'image/'+format(buffer)!==mime)fail('PHOTO_INVALID')
  try{
    const sharp=require('sharp')
    const input=sharp(buffer,{failOn:'warning',limitInputPixels:40000000})
    const metadata=await input.metadata()
    if(!['jpeg','png','webp'].includes(metadata.format)||(metadata.pages||1)!==1)fail('PHOTO_INVALID')
    // Decode pixels, normalize orientation and omit source EXIF/GPS metadata.
    const {data,info}=await input.rotate().resize({width:2560,height:2560,fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer({resolveWithObject:true})
    if(!data.length||data.length>MAX_BYTES)fail('PHOTO_INVALID')
    return {buffer:data,width:info.width,height:info.height,size:data.length,mime:'image/webp'}
  }catch(_){fail('PHOTO_INVALID')}
}
module.exports={normalize,format,MAX_BYTES,CHUNK_BYTES}
