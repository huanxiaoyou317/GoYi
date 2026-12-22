// Only the exact notice line supplied by the knowledge service gets emphasis.
function maintenanceParts(text,alert){
  if(!alert||!text)return null
  const notices=new Set(alert.split('\n'))
  const parts=text.split('\n').map((line,i)=>({text:(i?'\n':'')+line,maintenance:notices.has(line)}))
  return parts.some(part=>part.maintenance)?parts:null
}
module.exports={maintenanceParts}
