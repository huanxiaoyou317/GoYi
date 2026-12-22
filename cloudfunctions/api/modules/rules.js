const {object}=require('../shared/validation')
const rules=require('../shared/plan-rules')
const {knowledge}=require('../shared/knowledge-context')
module.exports={'rule.list':async({data})=>{
  object(data,[])
  return {items:rules.list(),knowledgeVersion:knowledge.version}
}}
