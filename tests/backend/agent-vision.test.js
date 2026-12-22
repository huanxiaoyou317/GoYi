const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createApi}=require('../../cloudfunctions/api/core')
const sharp=require('../../cloudfunctions/api/node_modules/sharp')
const hash=require('../../cloudfunctions/api/shared/hash')
const snapshot=require('../../cloudfunctions/api/knowledge.json')
const {configuredVision}=require('../../cloudfunctions/api/shared/qwen-vision')
const {publish}=require('../../cloudfunctions/api/shared/knowledge-store')
const {memory}=require('./memory')
const {definitions}=require('../../cloudfunctions/api/shared/plan-rules')
const {matchClues,scenicPoints}=require('../../cloudfunctions/api/shared/vision-evidence')

const context={APPID:'app',OPENID:'synthetic-traveller'}
const userId=hash('app\0'+context.OPENID)
const input=(image,mime='image/jpeg')=>({imageBase64:image.toString('base64'),mime})
const output=(signs=[],guesses=[])=>({signs,guesses})
const jpeg=(width=64,height=32)=>sharp({create:{width,height,channels:3,background:'#369'}})
  .jpeg().withMetadata({orientation:6}).toBuffer()
const apiRequest=(api,action,data={},requestId='vision-test-id',epoch=0,who=context)=>api({action,data,requestId,epoch},who)
const code=result=>result.error?.code

test('disabled vision is reported by history and cannot reach knowledge or a provider',async()=>{
  const db=memory()
  const api=createApi({db,appId:'app',knowledgeSource:'database'})
  assert.equal((await apiRequest(api,'chat.history')).data.visionAvailable,false)
  assert.equal(code(await apiRequest(api,'agent.vision',{imageBase64:'bad'})),'VISION_UNAVAILABLE')
  assert.equal(code(await apiRequest(api,'agent.vision',{},'vision-test-id',0,{...context,APPID:'foreign'})),'UNAUTHENTICATED')
  assert.equal(code(await apiRequest(api,'agent.vision',{},'vision-test-id',9)),'DATA_CLEARED')
  assert.equal(await db.get('users',userId),null)
})

test('Qwen receives one rotated metadata-free photo and returns only bounded local knowledge',async()=>{
  const db=memory(),network=[],logs=[]
  const env={QWEN_VISION_ENABLED:'1',QWEN_VISION_WORKSPACE_ID:'synthetic-workspace',QWEN_VISION_API_KEY:'synthetic-key'}
  const visionModel=configuredVision(env,async (url,options)=>{
    network.push({url,options})
    return Response.json({choices:[{finish_reason:'stop',message:{
      content:JSON.stringify(output(['梅家大院','合成私有数据'])),reasoning_content:'never expose this'
    }}]})
  })
  const api=createApi({db,appId:'app',visionModel,log:(...args)=>logs.push(args)})
  const history=await apiRequest(api,'chat.history')
  assert.equal(history.data.visionAvailable,true)
  assert.equal(history.data.modelAvailable,false)
  const photo=await jpeg()
  const first=await apiRequest(api,'agent.vision',input(photo))
  const candidate=snapshot.spots.find(point=>point.id==='meijiayuan')
  assert.equal(first.data.status,'candidate')
  assert.ok(first.data.message.includes(candidate.name))
  assert.deepEqual(first.data.candidates,[{id:candidate.id,name:candidate.name,district:candidate.district,summary:candidate.summary}])
  assert.equal(first.data.knowledgeVersion,snapshot.version)
  const duplicate=await apiRequest(api,'agent.vision',input(photo))
  assert.deepEqual(duplicate,first)
  assert.equal(network.length,1)
  const {url,options}=network[0]
  assert.equal(url,'https://synthetic-workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(options.method,'POST')
  assert.equal(options.redirect,'error')
  assert.equal(options.headers.authorization,'Bearer synthetic-key')
  assert.ok(options.signal instanceof AbortSignal)
  const body=JSON.parse(options.body)
  assert.equal(body.model,'qwen3.7-plus-2026-05-26')
  assert.equal(body.thinking_budget,undefined)
  assert.equal(body.stream,false)
  assert.deepEqual(body.response_format,{type:'json_object'})
  assert.equal(body.tools,undefined)
  assert.equal(body.messages.length,1)
  assert.deepEqual(body.messages[0].content.map(part=>part.type),['image_url','text'])
  assert.match(body.messages[0].content[1].text,/JSON/)
  const dataUrl=body.messages[0].content[0].image_url.url
  assert.match(dataUrl,/^data:image\/jpeg;base64,/)
  const metadata=await sharp(Buffer.from(dataUrl.split(',')[1],'base64')).metadata()
  assert.deepEqual([metadata.width,metadata.height,metadata.exif,metadata.orientation],[32,64,undefined,undefined])
  const user=await db.get('users',userId)
  assert.equal(user.visionQuota.daily,1)
  assert.deepEqual(user.visionQuota.requests[0].outcome,{ids:['meijiayuan'],knowledgeVersion:snapshot.version})
  assert.equal(JSON.stringify(user).includes(photo.toString('base64')),false)
  assert.equal(JSON.stringify(user).includes('合成私有数据'),false)
  assert.equal(await db.get('chat_sessions',userId),null)
  assert.deepEqual(logs,[])
  assert.deepEqual((await apiRequest(api,'chat.history')).data.messages,[])
})

test('PNG, WebP and progressive JPEG go through the same still image pipeline',async()=>{
  const photo=await jpeg()
  const samples=[
    input(await sharp(photo).png().toBuffer(),'image/png'),
    input(await sharp(photo).webp().toBuffer(),'image/webp'),
    input(await sharp(photo).jpeg({progressive:true}).toBuffer())
  ]
  const api=createApi({db:memory(),appId:'app',visionModel:async image=>{
    assert.equal((await sharp(image).metadata()).format,'jpeg')
    return output()
  }})
  for(const [i,data] of samples.entries()){
    const result=await apiRequest(api,'agent.vision',data,'accepted-photo-'+i)
    assert.equal(result.data?.status,'unknown')
  }
})

test('recognition rejects invalid, oversized, concatenated or animated photos before reserving quota',async()=>{
  const db=memory(),api=createApi({db,appId:'app',visionModel:()=>assert.fail('invalid image sent')})
  const photo=await jpeg()
  const png=await sharp(photo).png().toBuffer()
  const pngAnimationControl=Buffer.from('000000086163544c000000020000000000000000','hex')
  const invalid=[
    {imageBase64:'?'+photo.toString('base64'),mime:'image/jpeg'},
    input(photo,'image/heic'),
    input(Buffer.from('not-an-image'),'image/jpeg'),
    input(Buffer.concat([png.subarray(0,33),pngAnimationControl,png.subarray(33)]),'image/png'),
    input(Buffer.alloc(2*1024*1024+1)),
    input(await jpeg(5500,5000))
  ]
  for(const data of invalid)assert.equal(code(await apiRequest(api,'agent.vision',data)),'VISION_IMAGE_INVALID')
  assert.equal(await db.get('users',userId),null)
  assert.equal(code(await apiRequest(api,'agent.vision',{...input(photo),location:'not allowed'})),'INVALID_INPUT')
})

test('unlabeled architecture can match a known landmark and common, negated or unsupported clues stay unknown',async()=>{
  const db=memory()
  const samples=[
    output([], [{name:'台山梅家大院',features:['连排骑楼','围合成开阔广场']}]),
    output([], [{name:'崖南灯塔公园',features:['白色灯塔','渔船停泊在港湾']}]),
    output(['不存在的景点','古井烧鹅'], [{name:'梅家大院',features:['骑楼','老街']}]),
    output([], [{name:'崖门渔港',features:['附近没有灯塔','未见渔船','码头']}]),
    output([], [{name:'假地名',features:['连排骑楼','围合成开阔广场']}])
  ]
  let stamp=Date.parse('2026-12-15T15:59:00Z')
  const api=createApi({db,appId:'app',now:()=>stamp,visionDailyLimit:5,visionModel:async()=>samples.shift()||output()})
  const photo=input(await jpeg())
  const recognized=[]
  for(let i=0;i<5;i++){
    const result=await apiRequest(api,'agent.vision',photo,'new-vision-'+i)
    assert.equal(result.ok,true)
    recognized.push(result.data.candidates.map(item=>item.id))
  }
  assert.deepEqual(recognized,[['meijiayuan'],['yamen'],[],[],[]])
  assert.equal(code(await apiRequest(api,'agent.vision',photo,'over-quota-vision')),'VISION_RATE_LIMITED')
  stamp+=60000
  assert.equal((await apiRequest(api,'agent.vision',photo,'new-day-vision')).data.status,'unknown')
  assert.equal((await db.get('users',userId)).visionQuota.daily,1)
})

test('accepted visual combinations are checked against the current four-spot knowledge update',()=>{
  const points=scenicPoints(snapshot)
  const guess=(name,...features)=>output([], [{name,features}])
  assert.deepEqual(matchClues(points,guess('自力村','几座保存完好的碉楼','碉楼散布在水田和荷塘之间')),['zilicun'])
  assert.deepEqual(matchClues(points,guess('自力村','单座碉楼','水田')),[])
  assert.deepEqual(matchClues(points,guess('小鸟天堂','独木成林的榕树','榕须垂入水中','白鹭')),['xiaoniaotiantang'])
  assert.deepEqual(matchClues(points,guess('小鸟天堂','树林','白鹭','河面')),[])
  assert.deepEqual(matchClues(points,guess('新会人民会堂','宽阔的广场')),[])
  assert.deepEqual(matchClues(points,guess('新会人民会堂','对称会堂立柱门楼','门前宽阔广场')),['renminhuitang'])
  assert.deepEqual(matchClues(points,output(['新会人民会堂'])),['renminhuitang'])
  assert.deepEqual(matchClues(points,output(['赤坎古镇'])),['chikan'])
  assert.deepEqual(matchClues(points,guess('长堤','连排骑楼','沿江河畔堤岸')),['changdi'])
  assert.deepEqual(matchClues(points,guess('长堤','连排骑楼','老街商铺')),[])
  assert.deepEqual(matchClues(points,guess('陈皮村','竹匾晾晒陈皮','青砖古巷')),['chencun'])
  assert.deepEqual(matchClues(points,guess('崖南灯塔','白色灯塔','海边堤岸')),['yamen'])
  assert.deepEqual(matchClues(points,guess('自力村','碉楼顶部罗马柱廊与凉亭','荷花池塘')),['zilicun'])
  assert.deepEqual(matchClues(points,guess('梅家大院','两层骑楼','成排围合成长方形广场')),['meijiayuan'])
  assert.deepEqual(matchClues(points,guess('梅家大院','两层骑楼')),[])
})

test('a pending vision call reserves quota across API instances and same-ID content conflicts',async()=>{
  const db=memory()
  let reportStart,finish,calls=0
  const started=new Promise(resolve=>{reportStart=resolve})
  const visionModel=()=>{
    calls++;reportStart()
    return new Promise(resolve=>{finish=resolve})
  }
  const options={db,appId:'app',visionModel}
  const api=createApi(options),other=createApi(options)
  const photo=input(await jpeg()),different=input(await jpeg(64,40))
  const pending=apiRequest(api,'agent.vision',photo)
  await started
  assert.equal(code(await apiRequest(other,'agent.vision',photo)),'VISION_BUSY')
  assert.equal(code(await apiRequest(other,'agent.vision',photo,'independent-id')),'VISION_BUSY')
  assert.equal(code(await apiRequest(other,'agent.vision',different)),'IDEMPOTENCY_CONFLICT')
  finish(output())
  assert.equal((await pending).data.status,'unknown')
  assert.equal((await apiRequest(other,'agent.vision',photo)).data.status,'unknown')
  assert.equal(calls,1)
})

test('failure is sanitized and replayed without a second provider call',async()=>{
  const db=memory(),logs=[]
  let count=0
  const env={QWEN_VISION_ENABLED:'1',QWEN_VISION_WORKSPACE_ID:'work',QWEN_VISION_API_KEY:'synthetic-key'}
  assert.equal(configuredVision({...env,QWEN_VISION_ENABLED:'0'}),null)
  assert.equal(configuredVision({...env,QWEN_VISION_WORKSPACE_ID:'work.example.org'}),null)
  assert.equal(configuredVision({...env,QWEN_VISION_API_KEY:' '}),null)
  assert.equal(configuredVision({...env,QWEN_VISION_MODEL:'bad/model'}),null)
  let pickedModel=''
  const customVision=configuredVision({...env,QWEN_VISION_MODEL:'qwen-vl-plus'},async(_url,options)=>{
    pickedModel=JSON.parse(options.body).model
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output())}}]})
  })
  await customVision(await jpeg())
  assert.equal(pickedModel,'qwen-vl-plus')
  const visionModel=configuredVision(env,async ()=>{
    count++
    return new Response('upstream private text',{status:502})
  })
  const api=createApi({db,appId:'app',visionModel,log:(...args)=>logs.push(args)})
  const photo=input(await jpeg())
  assert.equal(code(await apiRequest(api,'agent.vision',photo)),'VISION_FAILED')
  assert.equal(code(await apiRequest(api,'agent.vision',photo)),'VISION_FAILED')
  assert.equal(count,1)
  assert.equal(JSON.stringify(logs).includes('private text'),false)
  assert.equal(JSON.stringify(await db.get('users',userId)).includes('private text'),false)
})

test('database-backed vision uses the active release and does not replay IDs into another version',async()=>{
  const db=memory()
  let calls=0
  const api=createApi({db,appId:'app',knowledgeSource:'database',visionModel:async()=>{
    calls++;return output(['合成景点'])
  }})
  const revision=name=>({spots:[{...snapshot.spots[0],name}],pois:[],rules:definitions()})
  const first=await publish(db,revision('合成景点'),null,userId,Date.now())
  const photo=input(await jpeg())
  const result=await apiRequest(api,'agent.vision',photo)
  assert.equal(result.data.knowledgeVersion,first.version)
  assert.equal(result.data.candidates[0].name,'合成景点')
  const second=await publish(db,revision('另一个合成景点'),first.version,userId,Date.now())
  assert.equal(code(await apiRequest(api,'agent.vision',photo)),'VISION_REPLAY_EXPIRED')
  const next=await apiRequest(api,'agent.vision',photo,'new-vision-id')
  assert.equal(next.data.knowledgeVersion,second.version)
  assert.equal(next.data.status,'unknown')
  assert.equal(calls,2)
})

test('account clearing discards receipts and rejects late results without resetting the day counter',async()=>{
  const db=memory()
  let reportStart,finish
  const started=new Promise(resolve=>{reportStart=resolve})
  const api=createApi({db,appId:'app',visionModel:()=>{
    reportStart()
    return new Promise(resolve=>{finish=resolve})
  }})
  const photo=input(await jpeg())
  const pending=apiRequest(api,'agent.vision',photo)
  await started
  let clear
  do{
    clear=await apiRequest(api,'user.clear',{},'clear-vision-id')
    assert.equal(clear.ok,true)
  }while(clear.data.pending)
  finish(output(['梅家大院']))
  assert.equal(code(await pending),'DATA_CLEARED')
  assert.equal(code(await apiRequest(api,'agent.vision',photo)),'DATA_CLEARED')
  const user=await db.get('users',userId)
  assert.equal(user.epoch,1)
  assert.equal(user.visionQuota.daily,1)
  assert.equal(user.visionQuota.requests,undefined)
})

test('unknown vision uses objective scene observation naturally without persisting raw clues',async()=>{
  const db=memory()
  const api=createApi({db,appId:'app',visionModel:async()=>({signs:[],guesses:[],scene:'一排岭南骑楼老街和沿街店铺'})})
  const photo=input(await jpeg())
  const res=await apiRequest(api,'agent.vision',photo,'scene-test-id')
  assert.equal(res.ok,true)
  assert.equal(res.data.status,'unknown')
  assert.ok(res.data.message.includes('一排岭南骑楼老街和沿街店铺'))
  assert.equal(JSON.stringify(await db.get('users',userId)).includes('骑楼'),false)
})

test('road-sign phrases match expanded Jiangmen knowledge base and unlisted signs get natural fallback',async()=>{
  const points=scenicPoints(snapshot)
  assert.deepEqual(matchClues(points,output(['我在启超故里 你在哪'])),['liangqichao-home'])
  assert.deepEqual(matchClues(points,output(['立园'])),['liyuan'])
  assert.deepEqual(matchClues(points,output(['马降龙碉楼群'])),['majianglong'])
  assert.deepEqual(matchClues(points,output(['五邑华侨华人博物馆'])),['qiaodu-museum'])

  const db=memory()
  const api=createApi({db,appId:'app',visionModel:async()=>({signs:['合成未收录打卡牌'],guesses:[],scene:'乡村古巷与牌坊'})})
  const photo=input(await jpeg())
  const res=await apiRequest(api,'agent.vision',photo,'unlisted-sign-id')
  assert.equal(res.ok,true)
  assert.equal(res.data.status,'unknown')
  assert.equal(res.data.unlistedSign,'合成未收录打卡牌')
  assert.ok(res.data.message.includes('合成未收录打卡牌'))
  assert.equal(JSON.stringify(await db.get('users',userId)).includes('合成未收录打卡牌'),false)
})

test('photo guide bypasses published DB dependency, preserves blocked scope and rejects invalid scope',async()=>{
  let calls=0
  const api=createApi({db:memory(),appId:'app',knowledgeSource:'database',visionModel:async(_img,_log,_q,guide)=>{
    assert.equal(guide,true)
    return {scope:++calls===1?'non_travel':'invalid',reply:'不应展示',name:'新会学宫',certain:true}
  }})
  const data=input(await jpeg())
  const first=await apiRequest(api,'guide.recognize',data)
  assert.equal(first.data.scope,'non_travel')
  assert.doesNotMatch(first.data.message,/不应展示/)
  assert.deepEqual((await apiRequest(api,'guide.recognize',data)).data,first.data)
  assert.equal(calls,1)
  assert.equal(code(await apiRequest(api,'guide.recognize',data,'second-guide')),'VISION_FAILED')
})

test('photo guide uses 40s, disables supported thinking and limits the sanitized image',async()=>{
  const {GUIDE_TIMEOUT_MS,TIMEOUT_MS}=require('../../cloudfunctions/api/shared/qwen-vision')
  assert.equal(GUIDE_TIMEOUT_MS,40000)
  assert.equal(TIMEOUT_MS,25000)
  const env={QWEN_VISION_ENABLED:'1',QWEN_VISION_WORKSPACE_ID:'synthetic',QWEN_VISION_API_KEY:'synthetic'}
  const calls=[]
  const fetch=async(url,options)=>{
    calls.push(JSON.parse(options.body))
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({scope:'jiangmen',reply:'合成讲解'})}}]})
  }
  const api=createApi({db:memory(),appId:'app',visionModel:configuredVision(env,fetch)})
  const photo=await jpeg(1800,1200)
  const res=await apiRequest(api,'guide.recognize',input(photo))
  assert.equal(res.ok,true)
  assert.equal(calls[0].enable_thinking,false)
  const bytes=Buffer.from(calls[0].messages[0].content[0].image_url.url.split(',')[1],'base64')
  const info=await sharp(bytes).metadata()
  assert.equal(Math.max(info.width,info.height),1024)
  assert.equal(info.exif,undefined)
  await configuredVision({...env,QWEN_VISION_MODEL:'custom-model'},fetch)(photo,()=>{},'',true)
  assert.equal(calls[1].enable_thinking,undefined)
})
