const {test}=require('node:test')
const assert=require('node:assert/strict')
const {configuredModel,deepseekModel}=require('../../cloudfunctions/api/shared/ai-model')
const {createApi}=require('../../cloudfunctions/api/core')
const {memory}=require('./memory')
const response=text=>({ok:true,json:async()=>({choices:[{message:{content:text}}]})})

test('DeepSeek configuration takes precedence and forwards messages without exposing credentials in the body',async()=>{
  const messages=[{role:'user',content:'长堤有什么故事？'}],calls=[]
  const model=configuredModel({DEEPSEEK_API_KEY:'test-key',DEEPSEEK_BASE_URL:'https://example.test/',AI_MODEL_GROUP:'unused',AI_MODEL_NAME:'unused'},async(url,options)=>{
    calls.push({url,options});return response('测试回答')
  })
  assert.equal(typeof model,'function')
  assert.equal(await model(messages),'测试回答')
  assert.equal(calls[0].url,'https://example.test/chat/completions')
  assert.equal(calls[0].options.headers.authorization,'Bearer test-key')
  const body=JSON.parse(calls[0].options.body)
  assert.deepEqual(body.messages,messages)
  assert.equal(body.model,'deepseek-flash')
  assert.deepEqual(body.thinking,{type:'disabled'})
  assert.deepEqual(body.response_format,{type:'json_object'})
  assert.equal(calls[0].options.body.includes('test-key'),false)
})

test('DeepSeek reasoner and explicit JSON opt-out preserve the deployed adapter options',async()=>{
  for(const env of [{DEEPSEEK_MODEL:'deepseek-reasoner'},{DEEPSEEK_JSON_MODE:'0'}]){
    let body
    const model=configuredModel({DEEPSEEK_API_KEY:'test-key',...env},async(_,options)=>{body=JSON.parse(options.body);return response('回答')})
    assert.equal(typeof model,'function')
    await model([])
    assert.equal(body.response_format,undefined)
    if(env.DEEPSEEK_MODEL){
      assert.equal(body.temperature,undefined)
      assert.equal(body.thinking,undefined)
    }else{
      assert.equal(body.model,'deepseek-flash')
      assert.deepEqual(body.thinking,{type:'disabled'})
    }
  }
  assert.equal(configuredModel({}),null)
  assert.equal(typeof configuredModel({AI_MODEL_GROUP:'configured',AI_MODEL_NAME:'configured'}),'function')
})

test('DeepSeek HTTP, malformed output and network errors map to safe application errors',async()=>{
  const cases=[
    [async()=>({ok:false,status:401}),'AI_UNAVAILABLE'],
    [async()=>({ok:false,status:403}),'AI_UNAVAILABLE'],
    [async()=>({ok:false,status:429}),'AI_BUSY'],
    [async()=>({ok:false,status:500}),'AI_FAILED'],
    [async()=>response('  '),'AI_FAILED'],
    [async()=>({ok:true,json:async()=>({choices:[]})}),'AI_FAILED'],
    [async()=>{throw new Error('private provider detail')},'AI_FAILED']
  ]
  for(const [fetchImpl,code] of cases){
    const model=configuredModel({DEEPSEEK_API_KEY:'test-key'},fetchImpl)
    assert.equal(typeof model,'function')
    await assert.rejects(model([]),e=>e.safeCode===code&&e.message===code)
  }
})

test('DeepSeek aborts a slow request before the existing 20 second chat deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let signal
  const model=configuredModel({DEEPSEEK_API_KEY:'test-key',DEEPSEEK_TIMEOUT_MS:'55000'},async(_,options)=>{
    signal=options.signal
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError'})),{once:true}))
  })
  assert.equal(typeof model,'function')
  const rejected=assert.rejects(model([]),e=>e.safeCode==='AI_TIMEOUT')
  t.mock.timers.tick(18000)
  await rejected
  assert.equal(signal.aborted,true)
})

test('DeepSeek adapter feeds the existing information chat API',async()=>{
  const db=memory(),calls=[]
  const output={kind:'answer',text:'长堤有骑楼建筑。',refs:['changdi'],draft:null}
  const model=configuredModel({DEEPSEEK_API_KEY:'test-key'},async(_,options)=>{calls.push(JSON.parse(options.body));return response(JSON.stringify(output))})
  assert.equal(typeof model,'function')
  const api=createApi({db,appId:'app',model})
  const result=await api({action:'chat.send',requestId:'deepseek-check-1',data:{message:'长堤有什么故事？',version:0,intent:'ask'}},{APPID:'app',OPENID:'alice'})
  assert.equal(result.ok,true)
  assert.equal(result.data.messages.at(-1).text,output.text)
  assert.equal(result.data.messages.at(-1).draft,null)
  assert.equal(calls.length,1)
})



const reply=(text,status=200)=>({ok:status<400,status,json:async()=>({choices:[{message:{content:text}}]}),text:async()=>'body'})

test('deepseek adapter stays off without a key and never falls back to a paid provider',()=>{
  assert.equal(deepseekModel({}),null)
  assert.equal(configuredModel({}),null)
})

test('deepseek adapter posts the conversation and returns the message content',async()=>{
  const calls=[]
  const fetchImpl=async(url,options)=>{calls.push({url,options});return reply('{"kind":"answer","text":"ok"}')}
  const model=configuredModel({DEEPSEEK_API_KEY:'sk-test',DEEPSEEK_MODEL:'deepseek-flash'},fetchImpl)
  assert.equal(typeof model,'function')
  const text=await model([{role:'system',content:'sys'},{role:'user',content:'江门怎么玩'}])
  assert.equal(text,'{"kind":"answer","text":"ok"}')
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'https://api.deepseek.com/chat/completions')
  assert.equal(calls[0].options.method,'POST')
  assert.equal(calls[0].options.headers.authorization,'Bearer sk-test')
  const body=JSON.parse(calls[0].options.body)
  assert.equal(body.model,'deepseek-flash')
  assert.equal(body.stream,false)
  assert.deepEqual(body.thinking,{type:'disabled'})
  assert.deepEqual(body.response_format,{type:'json_object'})
  assert.deepEqual(body.messages,[{role:'system',content:'sys'},{role:'user',content:'江门怎么玩'}])
  assert.equal(JSON.stringify(body).includes('sk-test'),false)
})

test('reasoner models drop unsupported sampling, thinking opt-out and json mode',async()=>{
  const calls=[]
  const model=configuredModel({DEEPSEEK_API_KEY:'sk-test',DEEPSEEK_MODEL:'deepseek-reasoner'},async(url,options)=>{calls.push(options);return reply('{}')})
  await model([{role:'user',content:'hi'}])
  const body=JSON.parse(calls[0].body)
  assert.equal(body.temperature,undefined)
  assert.equal(body.thinking,undefined)
  assert.equal(body.response_format,undefined)
})

test('http and transport failures map to safe codes instead of leaking provider detail',async()=>{
  const modelFor=(fetchImpl)=>configuredModel({DEEPSEEK_API_KEY:'sk-test'},fetchImpl)
  await assert.rejects(modelFor(async()=>reply('',401))([{role:'user',content:'x'}]),e=>e.safeCode==='AI_UNAVAILABLE')
  await assert.rejects(modelFor(async()=>reply('',429))([{role:'user',content:'x'}]),e=>e.safeCode==='AI_BUSY')
  await assert.rejects(modelFor(async()=>reply('',500))([{role:'user',content:'x'}]),e=>e.safeCode==='AI_FAILED')
  await assert.rejects(modelFor(async()=>reply(''))([{role:'user',content:'x'}]),e=>e.safeCode==='AI_FAILED')
  await assert.rejects(modelFor(async()=>({ok:true,status:200,json:async()=>({choices:[]})}))([{role:'user',content:'x'}]),e=>e.safeCode==='AI_FAILED')
  await assert.rejects(modelFor(async()=>{const e=new Error('aborted');e.name='AbortError';throw e})([{role:'user',content:'x'}]),e=>e.safeCode==='AI_TIMEOUT')
  await assert.rejects(modelFor(async()=>{throw new TypeError('network')})([{role:'user',content:'x'}]),e=>e.safeCode==='AI_FAILED')
})

test('tool mode accepts a tool-only reply and preserves ordinary chat JSON mode',async()=>{
  const tools=[{type:'function',function:{name:'submit_view',parameters:{type:'object'}}}]
  const calls=[{id:'c1',type:'function',function:{name:'submit_view',arguments:'{}'}}]
  let body
  const model=deepseekModel({DEEPSEEK_API_KEY:'test'},async(_,options)=>{
    body=JSON.parse(options.body)
    return {ok:true,json:async()=>({choices:[{message:{content:null,tool_calls:calls}}],usage:{completion_tokens:5}})}
  })
  const result=await model([],{tools,tool_choice:'auto',timeoutMs:15000})
  assert.deepEqual(result,{content:null,toolCalls:calls,usage:{completion_tokens:5}})
  assert.deepEqual(body.tools,tools)
  assert.equal(body.tool_choice,'auto')
  assert.equal(body.response_format,undefined)
})
