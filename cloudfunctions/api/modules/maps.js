const {fail,object,text,integer}=require('../shared/validation')
const {input}=require('../shared/maps-input')
const {knowledge}=require('../shared/knowledge-context')
const {evidence}=require('../shared/knowledge-facts')
const {planRoute}=require('./route-plan')
const {query,checkQuota,resultEnvelope}=require('../shared/map-query')
async function estimate(context){
 const {data,fuelConfig}=context
 object(data,['route','passengers','poiIds'])
 const route=input('route.drive',data.route),passengers=integer(data.passengers,1,20)
 const ids=data.poiIds===undefined?[]:data.poiIds
 if(!Array.isArray(ids)||ids.length>12)fail('INVALID_INPUT')
 const poiIds=[...new Set(ids.map(id=>text(id,80)))],points=new Map([...knowledge.spots,...knowledge.pois].map(p=>[p.id,p]))
 if(poiIds.some(id=>!points.has(id)))fail('INVALID_INPUT')
 const result=await query(context,'route.drive',route)
 const distance=result.status==='estimated'?result.distanceMeters:null
 let fuelCents=null,fuelSource=null
 if(distance!==null&&fuelConfig){
  try{
   const {litresPer100Km,priceCentsPerLitre,source}=fuelConfig
   evidence(source)
   if(typeof litresPer100Km==='number'&&Number.isFinite(litresPer100Km)&&litresPer100Km>0&&litresPer100Km<=50&&
     Number.isSafeInteger(priceCentsPerLitre)&&priceCentsPerLitre>0&&priceCentsPerLitre<=3000){
    fuelCents=Math.round(distance/1000*litresPer100Km/100*priceCentsPerLitre);fuelSource={...source,litresPer100Km,priceCentsPerLitre}
   }
  }catch(_){/* Invalid/missing server configuration stays unverified. */}
 }
 let tickets=0;const missing=[],ticketSources=[]
 for(const id of poiIds){
  const point=points.get(id),price=point.ticket?.priceCents,source=point.fieldSources?.ticket
  if(!Number.isSafeInteger(price)||price<0||!source){missing.push(id);continue}
  tickets+=price*passengers;ticketSources.push({poiId:id,priceCents:price,source})
 }
 const ticketCents=missing.length?null:tickets
 const tollCents=result.status==='estimated'?result.tollCents:null
 const hasKnown=tollCents!==null||fuelCents!==null||ticketSources.length>0
 const knownSubtotalCents=hasKnown?(tollCents??0)+(fuelCents??0)+tickets:null
 const status=result.status==='estimated'&&hasKnown?'estimated':'unverified'
 return {status,...(status==='unverified'?{reason:result.reason||'COST_UNVERIFIED'}:{}),route:result,passengers,tollCents,fuelCents,ticketCents,parkingCents:null,totalCents:null,
  knownSubtotalCents,perPersonKnownCents:knownSubtotalCents===null?null:Math.ceil(knownSubtotalCents/passengers),missingTicketIds:missing,
  fuelSource,ticketSources,knowledgeVersion:knowledge.version,
  warnings:['按一辆车估算；已知部分小计不代表完整预算。','门票按所选人数及资料单价估算，票种和优惠另核。','停车及其他消费未核实，不按零元计算。']}
}
module.exports={
 'place.search':context=>query(context,'place.search',input('place.search',context.data)),
 'geo.resolve':context=>query(context,'geo.resolve',input('geo.resolve',context.data)),
 'route.drive':context=>query(context,'route.drive',input('route.drive',context.data),context.deadline),
 'route.plan':context=>planRoute(context,{query,checkQuota,resultEnvelope,
  findKnowledgePoint:id=>knowledge.spots.find(point=>point.id===id)||knowledge.pois.find(point=>point.id===id)}),
 'cost.estimate':estimate
}
