const research=require('./research-skill')
const planning=require('./planning-skill')

const RESEARCH_INTENTS=new Set(['research','suggest'])

function selectSkill(intent){
  if(RESEARCH_INTENTS.has(intent))return 'research'
  if(planning.handles(intent))return 'planning'
  if(intent==='trip')return 'trip'
  return 'meta'
}

module.exports={research,planning,selectSkill}
