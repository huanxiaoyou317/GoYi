const {fail,object}=require('../shared/validation')
const hash=require('../shared/hash')
const {knowledge}=require('../shared/knowledge-context')
const {normalizeImage}=require('../shared/vision-image')
const {matchClues,matchReplyGuess,scenicPoints}=require('../shared/vision-evidence')
const {TIMEOUT_MS,GUIDE_TIMEOUT_MS}=require('../shared/qwen-vision')
const {reader}=require('../shared/travel-skills')

const DAY=86400000
const DEFAULT_MAX_PER_DAY=30
const LEASE_MS=TIMEOUT_MS+15000

function parseDailyLimit(value){
  if(value===undefined||value===null||value==='')return DEFAULT_MAX_PER_DAY
  const n=typeof value==='number'?value:(/^\d+$/.test(String(value).trim())?Number(String(value).trim()):NaN)
  return Number.isSafeInteger(n)&&n>=1&&n<=500?n:DEFAULT_MAX_PER_DAY
}

async function reserve(db,userId,now,id,fingerprint,maxPerDay,leaseMs=LEASE_MS){
  return db.transaction(async tx=>{
    const stamp=now(),day=Math.floor((stamp+8*3600000)/DAY)
    const user=await tx.get('users',userId)||{displayName:'旅行者',createdAt:stamp}
    const previous=user.visionQuota||{}
    const daily=previous.day===day?previous.daily:0
    const requests=(previous.requests||[]).filter(request=>stamp-request.at<DAY)
    const prior=requests.find(request=>request.id===id)
    if(prior){
      if(prior.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT')
      if(prior.outcome)return prior.outcome
      fail(stamp-prior.at<(prior.leaseMs||LEASE_MS)?'VISION_BUSY':'VISION_REPLAY_EXPIRED')
    }
    if(requests.some(request=>!request.outcome&&stamp-request.at<(request.leaseMs||LEASE_MS)))fail('VISION_BUSY')
    if(daily>=maxPerDay)fail('VISION_RATE_LIMITED')
    requests.push({id,fingerprint,at:stamp,...(leaseMs!==LEASE_MS?{leaseMs}:{})})
    await tx.set('users',userId,{...user,visionQuota:{day,daily:daily+1,requests}})
    return null
  }).catch(translateConflict)
}

async function finish(db,userId,id,outcome){
  await db.transaction(async tx=>{
    const user=await tx.get('users',userId)
    const quota=user?.visionQuota
    if(!quota?.requests.some(request=>request.id===id))fail('VISION_REPLAY_EXPIRED')
    const requests=quota.requests.map(request=>request.id===id?{...request,outcome}:request)
    await tx.set('users',userId,{...user,visionQuota:{...quota,requests}})
  }).catch(translateConflict)
}

function translateConflict(error){
  if(error?.safeCode==='CONFLICT')fail('VISION_BUSY')
  throw error
}

function cleanReply(raw,maxLen=900){
  if(typeof raw!=='string')return ''
  const s=raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]+/g,'')
    .replace(/\r\n/g,'\n')
    .replace(/\*\*/g,'')
    .replace(/^#{1,6}\s*/gm,'')
    .replace(/\n{3,}/g,'\n\n')
    .trim()
  if(!s)return ''
  return s.length>maxLen?s.slice(0,maxLen).trim():s
}

function cleanShort(raw,maxLen=40){
  if(typeof raw!=='string')return ''
  const s=raw.replace(/[\u0000-\u001f\r\n]+/g,' ').replace(/[「」"'`]/g,'').trim()
  if(!s||s.length>maxLen)return ''
  return s
}

function formatAddress(addr){
  if(!addr)return ''
  if(typeof addr==='string')return addr.trim()
  return typeof addr.text==='string'?addr.text.trim():''
}

function buildCandidateDetails(matchedPoints){
  const foods=knowledge.pois.filter(p=>p.cat==='food')
  return matchedPoints.map(point=>{
    const address=formatAddress(point.address)
    const openHours=typeof point.openHours==='string'?point.openHours.trim():''
    const suggestedDuration=typeof point.suggestedDuration==='string'?point.suggestedDuration.trim():''
    const visitNote=typeof point.visitNote==='string'?point.visitNote.trim():(typeof point.tip==='string'?point.tip.trim():'')
    let works=[]
    try{
      const rels=reader.relations('filmed_at',{placeId:point.id})
      works=[...new Set((rels.items||[]).map(r=>r.workTitle||r.title).filter(Boolean))]
    }catch(_){}
    const nearbyFoods=foods.filter(f=>f.district===point.district).slice(0,3)
      .map(({id,name,summary})=>({id,name,summary}))
    return {
      id:point.id,
      ...(address?{address}:{}),
      ...(openHours?{openHours}:{}),
      ...(suggestedDuration?{suggestedDuration}:{}),
      ...(visitNote?{visitNote}:{}),
      ...(works.length?{works}:{}),
      ...(nearbyFoods.length?{nearbyFoods}:{})
    }
  })
}

function sceneSuggestions(scene){
  if(!scene)return []
  const rules=[
    [/骑楼|老街|古镇|墟街|商铺/,['长堤历史文化街区（蓬江区）','赤坎华侨古镇（开平市）','台山梅家大院（台山市）']],
    [/碉楼|洋楼|古村|宗祠|故居|侨屋/,['开平自力村碉楼群（开平市）','马降龙碉楼群（开平市）','立园（开平市）','梁启超故居（新会区）']],
    [/灯塔|渔港|渔船|海|沙滩|岛|港湾|礁/,['崖门渔港 / 崖南灯塔（新会区）','那琴半岛（台山市）','海口埠（台山市）']],
    [/水乡|榕树|白鹭|鹭|湿地|白桥|河|湖|水田|荷塘/,['小鸟天堂（新会区）','古劳水乡（鹤山市）','石板沙（新会区）']],
    [/陈皮|会堂|礼堂|广场|博物馆|书店/,['新会陈皮村（新会区）','新会人民会堂（新会区）','中国侨都华侨华人博物馆（蓬江区）']],
    [/山|温泉|森林|公园|茶/,['圭峰山国家森林公园（新会区）','古兜温泉小镇（新会区）','白水带风景区（江海区）']]
  ]
  for(const [pattern,list] of rules){
    if(pattern.test(scene))return list
  }
  return []
}

function buildVisionMessage(candidates,candidateDetails,scene,unlistedSign){
  const detailById=new Map((candidateDetails||[]).map(d=>[d.id,d]))
  if(candidates.length===1){
    const first=candidates[0]
    const detail=detailById.get(first.id)||{}
    const lines=[`看着像是「${first.name}」（${first.district}）！${first.summary}`]
    if(detail.works?.length)lines.push(`影视取景：${detail.works.join('、')}`)
    if(detail.address)lines.push(`位置参考：${detail.address}`)
    const visitParts=[]
    if(detail.suggestedDuration)visitParts.push(`建议停留 ${detail.suggestedDuration}`)
    if(detail.openHours)visitParts.push(detail.openHours)
    if(visitParts.length)lines.push(`游览参考：${visitParts.join('；')}`)
    if(detail.visitNote)lines.push(`实用提示：${detail.visitNote}`)
    if(detail.nearbyFoods?.length)lines.push(`同区特色美食：${detail.nearbyFoods.map(f=>f.name).join('、')}`)
    lines.push('可直接点下方听普通话/粤语讲解、查看景点详情，或点「问问它」让我帮你安排顺路路线。')
    return lines.join('\n')
  }
  if(candidates.length>1){
    const names=candidates.map(item=>`「${item.name}」（${item.district}）`).join('、')
    const lines=[`这张图看着像 ${names} 这一带的风貌：`]
    for(const item of candidates){
      lines.push(`· ${item.name}：${item.summary}`)
    }
    const firstDetail=detailById.get(candidates[0].id)
    if(firstDetail?.nearbyFoods?.length){
      lines.push(`附近同区美食可顺路尝尝：${firstDetail.nearbyFoods.map(f=>f.name).join('、')}。`)
    }
    lines.push('你可以对照现场确认，或直接点下方听普通话/粤语讲解、点击「问问它」继续了解。')
    return lines.join('\n')
  }
  if(unlistedSign){
    const obs=scene?`（画面里能看到${scene}）`:''
    return `图里牌子上写着「${unlistedSign}」${obs}！这处点位 Go邑 暂未收录专属导览页，你可以直接告诉我你在哪个区或想怎么玩，我帮你查周边景点、美食和顺路路线。`
  }
  if(scene){
    const refs=sceneSuggestions(scene)
    if(refs.length){
      return `图里能看到「${scene}」，单看这个角度暂时还不能 100% 锁定具体哪一处。江门同类型常见取景地有：${refs.join('、')}。可以拍一下旁边的景点名牌或更开阔的建筑全景发我，或者直接告诉我你在哪个区，我帮你一起确认并介绍玩法和美食！`
    }
    return `这张图里主要是「${scene}」，暂时没看到明显的江门景区地标～如果想让我帮你认景点、查背景资料并听普通话或粤语讲解，可以拍一张景区牌匾、骑楼、碉楼或标志性建筑外观发给我！`
  }
  return '这张图暂时没能确定具体是江门哪一处景点，可以换一个包含景区牌匾或标志性建筑外观的角度再发给我试试～'
}

async function recognize({db,userId,epoch,requestId,data,now,visionModel,visionDailyLimit,log=()=>{}}){
  if(!visionModel)fail('VISION_UNAVAILABLE')
  object(data,['imageBase64','mime','question'])
  if(data.question!==undefined&&(typeof data.question!=='string'||data.question.length>300))fail('INVALID_INPUT')
  const question=typeof data.question==='string'?data.question.trim():''
  const image=await normalizeImage(data.imageBase64,data.mime,log)
  const id=hash('agent.vision\0'+userId+'\0'+epoch+'\0'+requestId)
  const fingerprint=hash(id+'\0'+data.imageBase64+'\0'+question)
  const knowledgeVersion=knowledge.version
  const points=scenicPoints(knowledge)
  let outcome=await reserve(db,userId,now,id,fingerprint,parseDailyLimit(visionDailyLimit))
  let scene='',unlistedSign='',modelReply='',scope='jiangmen'
  if(!outcome){
    try{
      const clues=await visionModel(image,log,question)
      const rawScope=typeof clues?.scope==='string'?clues.scope.trim().toLowerCase():''
      scope=['jiangmen','outside','non_travel'].includes(rawScope)?rawScope:'jiangmen'
      scene=scope==='non_travel'?'':cleanShort(clues?.scene,40)
      modelReply=cleanReply(clues?.reply,scope==='jiangmen'?900:220)
      let ids=[]
      if(scope==='jiangmen'){
        const matched=matchClues(points,clues)
        ids=matched.length?matched:matchReplyGuess(points,clues,modelReply)
        if(!ids.length&&Array.isArray(clues?.signs)&&clues.signs.length){
          const rawSign=cleanShort(clues.signs[0],30)
          if(rawSign&&rawSign.length>=2&&!/^(?:出口|入口|卫生间|洗手间|停车场|游客中心|欢迎光临|禁止拍照|恭喜发财|恭喜發財|新春快乐|新春快樂|新年快乐|新年快樂|万事如意|萬事如意|大吉大利|吉祥如意|福星高照|合家欢乐|平安喜乐|招财进宝|招財進寶|出入平安)$/.test(rawSign)){
            unlistedSign=rawSign
          }
        }
      }
      outcome={ids,knowledgeVersion}
    }catch(error){
      outcome={error:error?.safeCode==='VISION_TIMEOUT'?'VISION_TIMEOUT':'VISION_FAILED'}
    }
    // Store the bounded receipt only. Neither the original photo nor raw clues are persisted.
    await finish(db,userId,id,outcome)
  }
  if(outcome.error)fail(outcome.error)
  if(outcome.knowledgeVersion!==knowledgeVersion)fail('VISION_REPLAY_EXPIRED')
  const byId=new Map(points.map(point=>[point.id,point]))
  const matchedPoints=outcome.ids.map(id=>byId.get(id)).filter(Boolean)
  const candidates=matchedPoints.map(({id,name,district,summary})=>({id,name,district,summary}))
  const candidateDetails=buildCandidateDetails(matchedPoints)
  const boundaryFallback=scope==='non_travel'
    ?'我是江门五邑旅行助手小Goo，专注识别江门五邑景点与地道美食哦，暂不支持识别试题、证件、人物或其他非旅行图片。拍一张江门骑楼、碉楼、海岛或小吃发我试试吧～'
    :scope==='outside'
      ?'这处地标不在江门五邑范围内哦～小Goo专注江门五邑本地旅行导览，暂不提供外地详细攻略。如果想逛江门同类风貌（比如赤坎华侨古镇、开平碉楼或上下川岛），随时问我！'
      :''
  return {
    status:candidates.length?'candidate':'unknown',
    message:modelReply||boundaryFallback||buildVisionMessage(candidates,candidateDetails,scene,unlistedSign),
    ...(scope!=='jiangmen'?{scope}:{}),
    ...(scene?{scene}:{}),
    ...(unlistedSign?{unlistedSign}:{}),
    candidates,
    ...(candidateDetails.length?{candidateDetails}:{}),
    knowledgeVersion
  }
}

// Only persist the scope and matched ID, never the photo or model text.
const guidePlaces=require('../viking-catalogue.json').filter(row=>row.kind==='place')
async function guide({db,userId,epoch,requestId,data,now,visionModel,visionDailyLimit,log=()=>{}}){
  if(!visionModel)fail('VISION_UNAVAILABLE')
  object(data,['imageBase64','mime'])
  const started=Date.now()
  const image=await normalizeImage(data.imageBase64,data.mime,log,true)
  const normalized=Date.now()
  const id=hash(['guide.recognize',userId,epoch,requestId].join('\0'))
  const fingerprint=hash(id+'\0'+data.imageBase64)
  let receipt=await reserve(db,userId,now,id,fingerprint,parseDailyLimit(visionDailyLimit),GUIDE_TIMEOUT_MS+15000)
  let message='',name=''
  if(!receipt){
    const start=Date.now()
    try{
      const result=await visionModel(image,log,'',true)
      const scope=result?.scope
      if(!['jiangmen','outside','non_travel'].includes(scope))fail('VISION_FAILED')
      receipt={scope}
      if(scope==='jiangmen'){
        message=cleanReply(result.reply,260)
        if(!message)fail('VISION_FAILED')
        name=cleanShort(result.name,50)
        if(name && result.certain===true){
          const hits=guidePlaces.filter(p=>p.name===name||p.aliases?.includes(name))
          if(hits.length===1)receipt.placeId=hits[0].id
        }
      }
    }catch(error){
      receipt={error:error?.safeCode==='VISION_TIMEOUT'?'VISION_TIMEOUT':'VISION_FAILED'}
    }
    log('guide_timing',JSON.stringify({imageMs:normalized-started,quotaMs:start-normalized,modelMs:Date.now()-start,bytes:image.length,status:receipt.error||receipt.scope}))
    await finish(db,userId,id,receipt)
  }
  if(receipt.error)fail(receipt.error)
  const {scope,placeId}=receipt
  if(scope!=='jiangmen')return {scope,message:scope==='outside'?'这里似乎在江门五邑以外，试试拍摄江门本地景点。':'请拍摄景点、建筑或当地美食。'}
  const place=guidePlaces.find(p=>p.id===placeId)
  if(!message&&!place)fail('VISION_REPLAY_EXPIRED')
  return {scope,message:message||place.summary,name:place?.name||name,
    ...(place?{place:{id:place.id,district:place.district,summary:place.summary}}:{})}
}

module.exports={'agent.vision':recognize,'guide.recognize':guide}
