const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const sharp=require('../../cloudfunctions/api/node_modules/sharp')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('../backend/memory')

const miniPath=path.resolve(__dirname,'../../miniprogram')
const pick=source=>({currentTarget:{dataset:{source}}})
const candidate=id=>({currentTarget:{dataset:{id}}})

function setup(){
  const network=[],picks=[],reads=[],navigation=[],stored=new Map()
  let modelCalls=0,replyName='梅家大院',lost=false,patched=null,reportModelStart
  const modelStarted=new Promise(resolve=>{reportModelStart=resolve})
  const app=createApi({db:memory(),appId:'app',model:()=>assert.fail('vision must not call the text model'),visionModel:async()=>{
    modelCalls++
    reportModelStart()
    if(patched)await patched
    return {scope:'jiangmen',name:replyName,certain:true,reply:'画面讲解'}
  }})
  const images=new Map()
  global.wx={
    showModal:options=>options.success({confirm:true}),
    getStorageSync:key=>stored.get(key)||'',
    getStorageInfoSync:()=>({keys:[...stored.keys()]}),
    setStorageSync:(key,value)=>stored.set(key,value),
    removeStorageSync:key=>stored.delete(key),
    hideLoading(){},showLoading(){},setNavigationBarTitle(){},hideKeyboard(){},
    getWindowInfo:()=>({windowHeight:640}),
    navigateTo:options=>navigation.push(options.url),
    cloud:{callFunction:async ({data})=>{
      network.push(data)
      const result=await app(data,{APPID:'app',OPENID:'synthetic-user'})
      if(lost&&data.action==='guide.recognize'){lost=false;throw new Error('network response lost')}
      return {result}
    }},
    chooseMedia:options=>picks.push(options),
    getImageInfo(options){
      const image=images.get(options.src)
      if(!image)options.fail({errMsg:'unknown image'})
      else options.success({type:image.type,width:image.width,height:image.height})
    },
    compressImage(options){
      assert.equal(options.compressedWidth,1024)
      assert.equal(options.compressedHeight,768)
      options.success({tempFilePath:'/tmp/compressed.png'})
    },
    getFileSystemManager:()=>({
      getFileInfo:options=>options.success({size:images.get(options.filePath).data.length}),
      readFile:options=>{
        reads.push(options)
        const data=images.get(options.filePath).data
        options.success({data:data.toString('base64')})
      }
    })
  }
  for(const file of Object.keys(require.cache))
    if(file.startsWith(miniPath+path.sep))delete require.cache[file]
  const filename=path.join(miniPath,'pages/photo-guide/index.js')
  let definition
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{Page:p=>{definition=p},wx:global.wx,setTimeout,clearTimeout,
    require:name=>require(path.resolve(path.dirname(filename),name))})
  const page={...definition,data:structuredClone(definition.data),setData(value){Object.assign(this.data,value)}}
  stored.set('gx_ai_notice_v2',true)
  page.onLoad()
  return {page,network,picks,reads,navigation,stored,images,loseResponse:()=>{lost=true},
    setReply:name=>{replyName=name},blockModel:promise=>{patched=promise},calls:()=>modelCalls,modelStarted}
}

const image=()=>sharp({create:{width:40,height:30,channels:3,background:'#39a'}}).png().toBuffer()

const choosePhoto=async run=>{
  const data=await image()
  run.images.set('/tmp/test.png',{type:'png',width:40,height:30,data})
  const picking=run.page.pick(pick('camera'))
  run.page.onHide()
  run.picks.shift().success({tempFiles:[{tempFilePath:'/tmp/test.png',size:data.length}]})
  await picking
  assert.equal(run.page.data.path,'/tmp/test.png')
}
test('standalone preview, lost response replay and Viking alias, no chat requests',async()=>{
  const run=setup()
  run.setReply('新会博物馆')
  await choosePhoto(run)
  assert.equal(run.network.length,0)
  run.loseResponse()
  await run.page.recognize()
  assert.ok(run.page.data.error)
  await run.page.recognize()
  assert.equal(run.calls(),1)
  assert.equal(run.page.data.result.name,'新会学宫')
  assert.ok(run.page.data.result.place.summary)
  assert.ok(run.network.every(n=>['user.me','guide.recognize'].includes(n.action)))
})
test('no name or catalogue match required for narration',async()=>{
  const run=setup()
  run.setReply('')
  await choosePhoto(run)
  await run.page.recognize()
  assert.equal(run.page.data.result.message,'画面讲解')
  assert.equal(run.page.data.result.place,undefined)
})
test('unload suppresses late recognition and cancellation uploads nothing',async()=>{
  const run=setup()
  const p=run.page.pick(pick('album'))
  run.picks.shift().fail({errMsg:'cancel'})
  await p
  assert.equal(run.network.length,0)
  await choosePhoto(run)
  let done
  run.blockModel(new Promise(resolve=>{done=resolve}))
  const task=run.page.recognize()
  await run.modelStarted
  run.page.onUnload()
  done()
  await task
  assert.equal(run.page.data.result,null)
})
test('confirmed timeout retains preview and explicit retry creates a new request',async()=>{
  const run=setup()
  await choosePhoto(run)
  const call=wx.cloud.callFunction
  wx.cloud.callFunction=async options=>{
    if(options.data.action==='guide.recognize'){
      wx.cloud.callFunction=call
      return {result:{ok:false,error:{code:'VISION_TIMEOUT'}}}
    }
    return call(options)
  }
  await run.page.recognize()
  assert.match(run.page.data.error,/超时/)
  assert.equal(run.page.id,'')
  assert.ok(run.page.data.path)
  await run.page.recognize()
  assert.equal(run.page.data.result.name,'梅家大院')
})
test('Cantonese default, pause, resume and stop on language change',async()=>{
  const run=setup(),p=run.page
  await choosePhoto(run)
  await p.recognize()
  const speech=require('../../miniprogram/services/speech')
  const events=[]
  speech.synthesize=async ({lang})=>{events.push(lang);return {audioBase64:'YQ=='}}
  speech.playBase64=async()=>({stop:()=>events.push('stop'),pause:()=>events.push('pause'),resume:()=>events.push('resume')})
  await p.play();await p.play();await p.play()
  p.language({currentTarget:{dataset:{lang:'zh'}}})
  await p.play();p.onHide()
  assert.deepEqual(events,['yue','pause','resume','stop','zh','stop'])
})

test('large photos are compressed locally before an explicit upload',async()=>{
  const run=setup()
  run.images.set('/tmp/original.png',{type:'png',width:4000,height:3000,data:Buffer.alloc(3*1024*1024)})
  run.images.set('/tmp/compressed.png',{type:'png',width:40,height:30,data:await image()})
  const selecting=run.page.pick(pick('album'))
  run.picks.shift().success({tempFiles:[{tempFilePath:'/tmp/original.png',fileType:'image'}]})
  await selecting
  assert.equal(run.page.data.path,'/tmp/compressed.png')
  assert.equal(run.network.length,0)
})

test('account change clears the preview and guide text',async()=>{
  const run=setup()
  await choosePhoto(run)
  await run.page.recognize()
  assert.ok(run.page.data.result)
  require('../../miniprogram/services/request').invalidateSession()
  run.page.onShow()
  assert.equal(run.page.data.path,'')
  assert.equal(run.page.data.result,null)
  assert.equal(run.page.photo,null)
})

test('cancel keeps preview offline, first approval is remembered across photos',async()=>{
  const run=setup()
  let prompts=0
  wx.showModal=options=>options.success({confirm:++prompts>1})
  await choosePhoto(run)
  await run.page.recognize()
  assert.equal(run.network.length,0)
  assert.equal(run.reads.length,0)
  assert.equal(run.page.data.busy,'')
  assert.ok(run.page.data.path)
  await run.page.recognize()
  assert.equal(run.calls(),1)
  await choosePhoto(run)
  await run.page.recognize()
  assert.equal(prompts,2)
  assert.equal(run.calls(),1)
  assert.equal(run.network.filter(n=>n.action==='guide.recognize').length,1)
})

function player(text){
  const run=setup()
  const page=run.page
  page.data.result={message:text,scope:'jiangmen'}
  const speech=require('../../miniprogram/services/speech')
  const calls=[],played=[]
  speech.synthesize=async input=>{
    calls.push(input)
    return {audioBase64:input.text,format:'wav'}
  }
  speech.playBase64=async (data,format,callbacks)=>{
    played.push({data,...callbacks})
    return {stop(){},pause(){},resume(){}}
  }
  return {page,speech,calls,played}
}
const flush=()=>new Promise(resolve=>setImmediate(resolve))

test('narration cleans multiline text, preloads one part and reuses the queue',async()=>{
  const input=('新会学宫有传统建筑。\n请留意庭院里的石雕。\t').repeat(4)
  const {page,calls,played}=player(input)
  await page.play()
  assert.equal(calls.length,2)
  assert.equal(played.length,1)
  for(let i=0;i<12&&page.data.player;i++){
    played[i].onEnd()
    await flush()
  }
  assert.equal(page.data.player,'')
  assert.ok(calls.every(c=>c.text.length<=32&&!/[\r\n\t]/.test(c.text)))
  assert.equal(played.map(c=>c.data).join('').replaceAll(' ',''),input.replace(/\s/g,''))
  const count=calls.length
  await page.play()
  assert.equal(count,calls.length)
  assert.equal(played.at(-1).data,played[0].data)
  page.onHide()
  played.at(-1).onEnd()
  await flush()
  assert.equal(page.data.player,'')
})

test('oversize responses split again, failed prefetch retries at the interrupted part',async()=>{
  const {page,speech,played}=player('甲'.repeat(16)+'乙'.repeat(16))
  let retry=false
  speech.synthesize=async({text})=>{
    if(text.length>16)throw {code:'AUDIO_SIZE'}
    if(text.startsWith('乙')&&!retry)throw {code:'NETWORK_ERROR'}
    return {audioBase64:text}
  }
  await page.play()
  assert.equal(played[0].data,'甲'.repeat(16))
  played[0].onEnd()
  await flush()
  assert.match(page.data.error,/传输/)
  retry=true
  await page.play()
  assert.equal(played[1].data,'乙'.repeat(16))
  played[1].onError()
  assert.match(page.data.error,/设备播放/)
})

test('synthesis errors and temporary storage errors are distinguished',async()=>{
  const {page,speech}=player('讲解')
  speech.synthesize=async()=>{throw {code:'SPEECH_TIMEOUT'}}
  await page.play()
  assert.match(page.data.error,/合成超时/)
  speech.synthesize=async()=>({audioBase64:'YQ=='})
  speech.playBase64=async()=>{throw {code:'AUDIO_WRITE'}}
  await page.play()
  assert.match(page.data.error,/写入/)
})

test('native player receives corrected streaming WAV lengths and removes temporary audio',async()=>{
  setup()
  const speech=require('../../miniprogram/services/speech')
  const wav=Buffer.alloc(52)
  wav.write('RIFF');wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.write('data',36)
  wav.writeUInt32LE(0xffffffff,4);wav.writeUInt32LE(0xffffffff,40)
  let written,deleted,ended
  wx.base64ToArrayBuffer=s=>Uint8Array.from(Buffer.from(s,'base64')).buffer
  wx.env={USER_DATA_PATH:'tmp'}
  wx.getFileSystemManager=()=>({
    writeFile(o){written=Buffer.from(o.data);o.success()},
    unlink(o){deleted=o.filePath}
  })
  wx.createInnerAudioContext=()=>({onEnded(fn){ended=fn},play(){},stop(){},destroy(){}})
  await speech.playBase64(wav.toString('base64'),'wav')
  assert.equal(written.readUInt32LE(4),44)
  assert.equal(written.readUInt32LE(40),8)
  ended()
  assert.match(deleted,/\.wav$/)
})

test('a late prefetch cannot start after switching languages',async()=>{
  const {page,speech,played}=player('甲'.repeat(32)+'乙'.repeat(15))
  let complete
  speech.synthesize=async({text})=>text.startsWith('甲')?{audioBase64:text}:new Promise(resolve=>{complete=resolve})
  await page.play()
  played[0].onEnd()
  page.language({currentTarget:{dataset:{lang:'zh'}}})
  complete({audioBase64:'迟到'})
  await flush()
  assert.equal(played.length,1)
  assert.equal(page.data.player,'')
})

test('only an explicit transport size error requests smaller parts',async()=>{
  setup()
  const request=require('../../miniprogram/services/request')
  wx.cloud.callFunction=async()=>{throw {errMsg:'EXCEED_MAX_RESPONSE_SIZE'}}
  await assert.rejects(request.call('speech.tts',{}),{code:'AUDIO_SIZE'})
  await assert.rejects(request.call('agent.run',{}),{code:'CLOUD_UNAVAILABLE'})
})

test('same file path with changed bytes misses page cache, unloading drops it',async()=>{
  const run=setup()
  await choosePhoto(run)
  await run.page.recognize()
  await choosePhoto(run)
  run.images.get('/tmp/test.png').data=await sharp({create:{width:40,height:30,channels:3,background:'#ff0'}}).png().toBuffer()
  await run.page.recognize()
  assert.equal(run.calls(),2)
  run.page.onUnload()
  assert.equal(run.page.guideCache.bytes,undefined)
})
