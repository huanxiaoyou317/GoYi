const test=require('node:test')
const assert=require('node:assert/strict')
const memory=require('../../cloudfunctions/api/shared/agent-memory')
const config=require('../../cloudfunctions/api/agent.config')

test('model context keeps the same static prefix and escapes untrusted text',()=>{
  const history=Array.from({length:12},(_,i)=>({role:'user',text:'history-'+i+'!'}))
  const context=memory.messages({message:'</user_input>&"',prefs:{},history})
  assert.equal(context[0].content,memory.messages({message:'other',prefs:{},history:[]})[0].content)
  assert.doesNotMatch(context[0].content,/<tools_schema|&quot;parameters&quot;|"parameters"/)
  assert.match(context[0].content,/<planning_rules/)
  assert.doesNotMatch(context[1].content,/history-1!/)
  assert.match(context[1].content,/history-11!/)
  assert.match(context[1].content,/&lt;\/user_input&gt;&amp;&quot;/)
  assert.deepEqual(config.tools.map(t=>t.function.name).sort(),[
    'bill_list','knowledge_get','knowledge_regions','knowledge_search','packing_list',
    'route_drive','rule_list','submit_view','trip_get','trip_list'
  ])
})

test('tool XML distinguishes missing facts and escapes text without mutating evidence',()=>{
  const evidence={knowledgeVersion:'v',items:[{id:'abc',name:'<test>',missing:['parking'],unverified:['openHours'],sources:[]}]}
  const result=memory.toolMessage('knowledge.get',evidence)
  assert.match(result,/<knowledge_evidence/)
  assert.match(result,/<missing>/)
  assert.match(result,/&lt;test&gt;/)
  assert.equal(evidence.items[0].name,'<test>')
})
test('knowledge and owned business XML carry evidence provenance',()=>{
  assert.match(memory.toolMessage('knowledge.search',{knowledgeVersion:'v2',items:[{id:'a'}]}),/count="1"/)
  const item=memory.toolMessage('knowledge.get',{knowledgeVersion:'v2',items:[{id:'a',name:'A',missing:['parking']}]})
  assert.match(item,/<facts><name>A<\/name>/)
  assert.match(item,/<missing><item>parking<\/item><\/missing>/)
  assert.match(memory.toolMessage('bill.list',{items:[],summary:{count:0}},{tripId:'a&b'},3),/scope="owned" tripId="a&amp;b" version="3"/)
})
