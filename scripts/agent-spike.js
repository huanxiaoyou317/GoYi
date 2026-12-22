// Run locally with --live to measure DeepSeek using only synthetic public travel questions.
// The default --replay exercises the same adapter and report format without network access.
const {deepseekModel}=require('../cloudfunctions/api/shared/ai-model')
const config=require('../cloudfunctions/api/agent.config')
const memory=require('../cloudfunctions/api/shared/agent-memory')
const cases=[
  ['想查新会取景地','knowledge_search',{district:'新会区'}],
  ['查看长堤的出处','knowledge_get',{ids:['changdi']}],
  ['江门各区有多少条资料','knowledge_regions',{}],
  ['查看半天行程规则','rule_list',{}],
  ['帮我安排五天','submit_view',{layout:'refuse',slots:{reason:'duration'}}]
]
async function run(mode){
  if(!['--live','--replay'].includes(mode))throw new Error('USAGE')
  let replay
  const mockFetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:null,tool_calls:[
    {type:'function',id:'synthetic',function:{name:replay[1],arguments:JSON.stringify(replay[2])}}
  ]}}],usage:{prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:0,completion_tokens:0}})})
  const model=mode==='--live'?deepseekModel({DEEPSEEK_API_KEY:process.env.DEEPSEEK_API_KEY,DEEPSEEK_MODEL:'deepseek-flash'}):
    deepseekModel({DEEPSEEK_API_KEY:'synthetic'},mockFetch)
  if(!model)throw new Error('AI_UNAVAILABLE')
  for(const [i,sample] of cases.entries()){
    replay=sample
    const messages=memory.messages({message:sample[0],prefs:{},history:[]})
    const start=performance.now()
    try{
      const result=await model(messages,{tools:config.tools,tool_choice:{type:'function',function:{name:sample[1]}},timeoutMs:config.modelMs})
      const call=result.toolCalls[0]
      if(call?.function?.name!==sample[1]||typeof call.function.arguments!=='string')throw new Error('AI_INVALID_OUTPUT')
      JSON.parse(call.function.arguments)
      const usage=result.usage
      const hit=Number(usage.prompt_cache_hit_tokens)||0,miss=Number(usage.prompt_cache_miss_tokens)||0
      console.log(JSON.stringify({mode:mode.slice(2),case:i+1,tool:sample[1],ms:Math.round(performance.now()-start),
        hit,miss,hitRatio:hit+miss?hit/(hit+miss):null,completion:Number(usage.completion_tokens)||0}))
    }catch(error){
      console.error(JSON.stringify({mode:mode.slice(2),case:i+1,ms:Math.round(performance.now()-start),
        error:['AI_UNAVAILABLE','AI_TIMEOUT','AI_BUSY','AI_FAILED'].includes(error.safeCode)?error.safeCode:'AI_INVALID_OUTPUT'}))
      process.exitCode=1
    }
  }
}
if(require.main===module)run(process.argv[2]||'--replay').catch(error=>{
  console.error(['AI_UNAVAILABLE','AI_TIMEOUT','AI_INVALID_OUTPUT','AI_BUSY'].includes(error.safeCode||error.message)?error.safeCode||error.message:'SPIKE_FAILED')
  process.exitCode=1
})
