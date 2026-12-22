const speech=require('../../services/speech')

// Keep each Base64 response comfortably below the mini program transport cap.
function splitText(text,limit=32){
  const chars=Array.from(text.replace(/[\u0000-\u001f\u007f\s]+/g,' ').trim())
  const parts=[]
  while(chars.length){
    let end=Math.min(limit,chars.length)
    if(chars.length>limit){
      for(let i=end;i>=limit/2;i--){
        if(/[。！？；，、：,.!? ]/.test(chars[i-1])){end=i;break}
      }
    }
    const part=chars.splice(0,end).join('').trim()
    if(part)parts.push(part)
  }
  return parts
}

function explain(err){
  switch(err?.code){
    case 'AUDIO_WRITE':return '音频文件写入失败，请检查设备存储空间。'
    case 'AUDIO_PLAY':return '设备播放失败，请检查音频输出或重试。'
    case 'AUDIO_SIZE':return '该段音频过大，请重试。'
    case 'INVALID_RESPONSE':
    case 'NETWORK_ERROR':
    case 'CLOUD_UNAVAILABLE':return '语音传输失败，请检查网络后重试。'
    case 'SPEECH_TIMEOUT':return '语音合成超时，请重试。'
    case 'SPEECH_UNAVAILABLE':return '语音服务尚未开放。'
    default:return '语音合成失败，请重试。'
  }
}

// Only one current narration per language. A pending promise is also reused on replay.
function narration(result,lang){
  const extra=result.place?.summary
  const text=extra&&!result.message.includes(extra)?result.message+' '+extra:result.message
  const parts=splitText(text)
  const cache=new Map()
  let retained=0
  function load(index){
    const part=parts[index]
    if(cache.has(part))return cache.get(part)
    const task=speech.synthesize({text:part,lang}).then(audio=>{
      if(!audio?.audioBase64)throw {code:'INVALID_RESPONSE'}
      const size=audio.audioBase64.length
      if(size>1000000)throw {code:'AUDIO_SIZE'}
      if(retained+size<=6*1024*1024)retained+=size
      else cache.delete(part)
      return {audio}
    }).catch(error=>{
      cache.delete(part)
      return {error:error||{code:'SPEECH_FAILED'}}
    })
    cache.set(part,task)
    return task
  }
  return {parts,load,index:0}
}
module.exports={splitText,narration,explain}
