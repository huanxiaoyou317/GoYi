const {fail,object,text,dateInput}=require('./validation')
function evidence(source){
 object(source,['label','url','verifiedOn'])
 text(source.label,200);const url=text(source.url,1000)
 if(!/^https:\/\/[^\s]+$/.test(url))fail('INVALID_INPUT')
 dateInput(source.verifiedOn)
}
function facts(point){
 const fields=['address','location','openingWindows','walking','ticket','parking']
 if(point.fieldSources!==undefined){
  object(point.fieldSources,[...fields,'summary','openHours','suggestedDuration','visitNote','tip'])
  for(const source of Object.values(point.fieldSources))evidence(source)
 }
 for(const field of fields)if(point[field]!=null){
  if(!point.fieldSources?.[field])fail('INVALID_INPUT')
 }
 if(point.address!=null){
  object(point.address,['text','scope'])
  text(point.address.text,200)
  if(!['area','operator','entrance'].includes(point.address.scope))fail('INVALID_INPUT')
 }
 if(point.location!=null){
  const p=point.location;object(p,['lat','lng','coordinateSystem'])
  if(p.coordinateSystem!=='GCJ-02'||!Number.isFinite(p.lat)||!Number.isFinite(p.lng)||p.lat<20||p.lat>25||p.lng<109||p.lng>117)fail('INVALID_INPUT')
 }
 if(point.walking!=null&&!['low','moderate','high'].includes(point.walking))fail('INVALID_INPUT')
 for(const field of ['ticket','parking'])if(point[field]!=null){
  object(point[field],['priceCents','note'])
  if(point[field].priceCents!==undefined&&(!Number.isSafeInteger(point[field].priceCents)||point[field].priceCents<0||point[field].priceCents>10000000))fail('INVALID_INPUT')
  if(point[field].note!==undefined)text(point[field].note,500)
  if(point[field].priceCents===undefined&&point[field].note===undefined)fail('INVALID_INPUT')
 }
 if(point.openingWindows!=null){
  if(!Array.isArray(point.openingWindows)||point.openingWindows.length>40)fail('INVALID_INPUT')
  const keys=new Set()
  for(const row of point.openingWindows){
   object(row,['date','weekday','windows','source'])
   if((row.date===undefined)===(row.weekday===undefined))fail('INVALID_INPUT')
   if(row.date!==undefined)dateInput(row.date)
   else if(!Number.isInteger(row.weekday)||row.weekday<0||row.weekday>6)fail('INVALID_INPUT')
   const key=row.date||'weekday-'+row.weekday
   if(keys.has(key))fail('INVALID_INPUT');keys.add(key)
   evidence(row.source)
   if(!Array.isArray(row.windows)||row.windows.length>8)fail('INVALID_INPUT')
   let previous=0
   for(const window of row.windows){
    object(window,['start','end'])
    const minutes=value=>typeof value==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3)):NaN
    const start=minutes(window.start),end=minutes(window.end)
    if(!(start>=previous&&start<end&&end<=1440))fail('INVALID_INPUT')
    previous=end
   }
  }
 }
}
module.exports={facts,evidence}
