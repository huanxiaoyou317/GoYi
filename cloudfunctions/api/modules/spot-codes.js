const hash=require('../shared/hash')
const {fail,object,text}=require('../shared/validation')
const {knowledge}=require('../shared/knowledge-context')
const PAGE='pages/spot/spot'
function imageExtension(buffer){
  // This is the trusted WeChat response, not an arbitrary user upload. Reject
  // JSON error bodies before storing a file which merely has an image suffix.
  if(!Buffer.isBuffer(buffer)||buffer.length<12||buffer.length>2*1024*1024)fail('CODE_GENERATION_FAILED')
  if(buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) && buffer.subarray(-8).equals(Buffer.from('49454e44ae426082','hex')))return 'png'
  if(buffer[0]===255&&buffer[1]===216&&buffer[2]===255&&buffer[buffer.length-2]===255&&buffer[buffer.length-1]===217)return 'jpg'
  fail('CODE_GENERATION_FAILED')
}
const view=(row,reused)=>({spotId:row.spotId,scene:row.scene,name:row.name,envVersion:row.envVersion,fileID:row.fileID,reused})
async function generate({db,now,data,isAdmin,cloud}){
  if(!isAdmin)fail('FORBIDDEN')
  object(data,['spotId','envVersion'])
  const spotId=text(data.spotId,80),spot=knowledge.spots.find(s=>s.id===spotId)
  const envVersion=data.envVersion===undefined?'trial':data.envVersion
  if(!spot||!['trial','release'].includes(envVersion))fail('INVALID_INPUT')
  if(!cloud)fail('CODE_UNAVAILABLE')
  const id=hash('spot-code-v1\0'+envVersion+'\0'+spot.id)
  const claim=await db.transaction(async tx=>{
    const old=await tx.get('spot_codes',id)
    if(old?.status==='ready')return old
    if(old?.status==='generating'&&old.leaseUntil>now())fail('CODE_BUSY')
    const row={spotId:spot.id,scene:spot.sceneCode,name:spot.name,envVersion,status:'generating',attempt:(old?.attempt||0)+1,leaseUntil:now()+120000}
    await tx.set('spot_codes',id,row)
    return row
  })
  if(claim.status==='ready')return view(claim,true)
  try{
    const response=await cloud.openapi.wxacode.getUnlimited({scene:spot.sceneCode,page:PAGE,envVersion,width:430,checkPath:envVersion==='release'})
    const extension=imageExtension(response && response.buffer)
    // A timed-out worker cannot replace a newer completed record.
    await db.transaction(async tx=>{const row=await tx.get('spot_codes',id);if(row?.attempt!==claim.attempt||row.status!=='generating')fail('CODE_BUSY')})
    const upload=await cloud.uploadFile({cloudPath:'spot-codes/v1/'+envVersion+'/'+spot.sceneCode+'.'+extension,fileContent:response.buffer})
    if(!upload||typeof upload.fileID!=='string'||!upload.fileID.startsWith('cloud://'))fail('CODE_GENERATION_FAILED')
    const ready={...claim,status:'ready',fileID:upload.fileID,createdAt:now(),leaseUntil:0}
    await db.transaction(async tx=>{
      const row=await tx.get('spot_codes',id)
      if(row?.attempt!==claim.attempt||row.status!=='generating')fail('CODE_BUSY')
      await tx.set('spot_codes',id,ready)
    })
    return view(ready,false)
  }catch(error){
    try{await db.transaction(async tx=>{
      const row=await tx.get('spot_codes',id)
      if(row?.attempt===claim.attempt&&row.status==='generating')await tx.set('spot_codes',id,{...row,status:'failed',leaseUntil:0})
    })}catch(_){/* A process crash or database failure is recoverable after the lease expires. */}
    if(error.safeCode)throw error
    fail('CODE_GENERATION_FAILED')
  }
}
module.exports={'spotCode.generate':generate}
