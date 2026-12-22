const {fail}=require('./validation')

// Both the adapter and the page-level wait read the same budget so a slow model
// reports AI_TIMEOUT instead of being killed by the function timeout.
function replyTimeout(env=process.env){
  const value=Number(env.AI_REPLY_TIMEOUT_MS)
  return Number.isFinite(value)&&value>=5000&&value<=55000?value:20000
}

function statusCode(status){
  if(status===401||status===403)return 'AI_UNAVAILABLE'
  if(status===429)return 'AI_BUSY'
  return 'AI_FAILED'
}

// DeepSeek's public API, called with a server-side key. The key is read from the
// environment, sent only in the Authorization header, and never logged.
function deepseekModel(env=process.env,fetchImpl=globalThis.fetch){
  const key=env.DEEPSEEK_API_KEY
  if(!key||typeof fetchImpl!=='function')return null
  const model=env.DEEPSEEK_MODEL||'deepseek-flash'
  const base=(env.DEEPSEEK_BASE_URL||'https://api.deepseek.com').replace(/\/+$/,'')
  const reasoner=/reasoner/i.test(model)
  const jsonMode=!reasoner&&env.DEEPSEEK_JSON_MODE!=='0'
  const configured=Number(env.DEEPSEEK_TIMEOUT_MS)
  const requested=Number.isFinite(configured)&&configured>=2000&&configured<=55000?configured:replyTimeout(env)-2000
  const timeout=Math.min(requested,replyTimeout(env)-2000)
  const invoke=async (messages,options={})=>{
    const controller=new AbortController()
    const timer=setTimeout(()=>controller.abort(),Math.min(timeout,options.timeoutMs??timeout))
    try{
      const response=await fetchImpl(base+'/chat/completions',{
        method:'POST',
        headers:{'content-type':'application/json',authorization:'Bearer '+key},
        body:JSON.stringify({model,messages,max_tokens:3500,stream:false,
          ...(reasoner?{}:{temperature:0.2,thinking:{type:'disabled'}}),
          ...(options.tools?{tools:options.tools,tool_choice:options.tool_choice??'auto'}:jsonMode?{response_format:{type:'json_object'}}:{})}),
        signal:controller.signal
      })
      if(!response.ok)fail(statusCode(response.status))
      const data=await response.json()
      const message=data?.choices?.[0]?.message
      const text=message?.content
      if(options.tools){
        const toolCalls=message?.tool_calls??[]
        if(!Array.isArray(toolCalls)||(!toolCalls.length&&typeof text!=='string'))fail('AI_FAILED')
        return {content:text??null,toolCalls,usage:data.usage??{}}
      }
      if(typeof text!=='string'||!text.trim())fail('AI_FAILED')
      return text
    }catch(error){
      if(error&&error.safeCode)throw error
      if(error&&error.name==='AbortError')fail('AI_TIMEOUT')
      fail('AI_FAILED')
    }finally{clearTimeout(timer)}
  }
  return Object.assign(invoke,{supportsTools:true})
}

// CloudBase AI stays as a dormant fallback for environments that still define a
// model group; it is never selected on its own when DeepSeek is configured.
function cloudbaseModel(env=process.env){
  const group=env.AI_MODEL_GROUP,model=env.AI_MODEL_NAME
  if(!group||!model)return null
  let instance
  const invoke=async (messages,options={})=>{
    if(options.tools)fail('AI_UNAVAILABLE')
    if(!instance){
      const tcb=require('@cloudbase/node-sdk')
      instance=tcb.init({env:tcb.SYMBOL_CURRENT_ENV,timeout:18000}).ai().createModel(group)
    }
    const result=await instance.generateText({model,messages,maxSteps:1,temperature:0.2,max_tokens:3500})
    if(result.error||typeof result.text!=='string')fail('AI_FAILED')
    return result.text
  }
  return Object.assign(invoke,{supportsTools:false})
}

function configuredModel(env=process.env,fetchImpl=globalThis.fetch){
  return deepseekModel(env,fetchImpl)||cloudbaseModel(env)
}

module.exports={configuredModel,deepseekModel,replyTimeout}
