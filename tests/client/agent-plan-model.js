// Synthetic provider for page tests that cross the real Agent tool boundary.
module.exports=function planModel(days){
  return async (messages,options)=>{
    if(options?.phase==='intent'){
      const {message}=JSON.parse(messages[1].content)
      return JSON.stringify({intent:'plan',explicit:true,quote:message,...({totalDays:1,durationQuote:message.includes('1日')?'1日':'1天',fields:{region:'新会区',transport:'drive',startDate:message.match(/20\d{2}-\d{2}-\d{2}/)?.[0]}})})
    }
    const lookup=messages.at(-1).role!=='tool'
    const args=lookup?{ids:days.flat().map(s=>s.id)}:{layout:'plan',slots:{days}}
    return {toolCalls:[{id:'call-plan',type:'function',function:{
      name:lookup?'knowledge_get':'submit_view',arguments:JSON.stringify(args)
    }}]}
  }
}
