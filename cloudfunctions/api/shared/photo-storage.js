const {fail}=require('./validation')
function createStorage(client){
  return {
    async reserve(path){
      const result=await client.getUploadMetadata({cloudPath:path})
      const id=result.data&&result.data.fileId
      if(result.code||typeof id!=='string'||!id.startsWith('cloud://'))fail('PHOTO_STORAGE_FAILED')
      return id
    },
    async write(path,fileID,buffer){
      const result=await client.uploadFile({cloudPath:path,fileContent:buffer})
      if(result.fileID!==fileID)fail('PHOTO_STORAGE_FAILED')
    },
    async remove(fileID){
      const result=await client.deleteFile({fileList:[fileID]})
      // NONEXIST can also mean insufficient permission; do not claim deletion.
      if(result.fileList?.[0]?.code!=='SUCCESS')fail('PHOTO_STORAGE_FAILED')
    },
    async urls(fileIDs,now){
      if(!fileIDs.length)return []
      const result=await client.getTempFileURL({fileList:fileIDs.map(fileID=>({fileID,maxAge:300,urlType:'COS_URL'}))})
      const rows=new Map((result.fileList||[]).map(row=>[row.fileID,row]))
      return fileIDs.map(id=>{
        const row=rows.get(id)
        try{
          if(row?.code!=='SUCCESS')fail('PHOTO_STORAGE_FAILED')
          const url=new URL(row.tempFileURL),range=(url.searchParams.get('q-sign-time')||'').split(';').map(Number)
          const expiresAt=range[1]*1000
          if(url.protocol!=='https:'||range.length!==2||!Number.isFinite(expiresAt)||expiresAt<=now||expiresAt>now+300000||range[1]-range[0]>300)fail('PHOTO_STORAGE_FAILED')
          return {url:url.href,expiresAt}
        }catch(_){return {url:'',expiresAt:0,error:'图片暂时无法读取，请刷新或稍后重试'}}
      })
    }
  }
}
function configuredStorage(env=process.env){
  // Enable only after private storage rules, Linux Sharp and <=60s function
  // runtime are verified. Local tests inject storage without changing cloud state.
  if(env.PHOTO_STORAGE_READY!=='true')return null
  const tcb=require('@cloudbase/node-sdk')
  return createStorage(tcb.init({env:tcb.SYMBOL_CURRENT_ENV,timeout:15000}))
}
module.exports={createStorage,configuredStorage}
