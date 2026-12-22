const catalogue=require('../viking-catalogue.json')
const VIKING_PLACES=catalogue.filter(item=>item.kind==='place')

// Source phrases must still exist in the selected knowledge snapshot. The
// paired observations are checked together, so a shared feature is insufficient.
const VISUAL_EVIDENCE={
  changdi:{source:'以骑楼、侨屋和侨乡街巷风貌为特色',observed:[/骑楼/,/江|河|水岸|河畔|临水|沿河|沿江|临江|堤岸|码头|大桥/]},
  chikan:{source:'侨乡骑楼古镇，建筑沿潭江展开',observed:[/骑楼|荣安楼|碉楼|牌楼|塔楼|钟楼/,/江|河|水岸|河畔|临水|沿河|沿江|铛铛车|古镇|荣安楼|穹顶|圆顶|角楼|侨乡/]},
  renminhuitang:{source:'会堂建筑，前有宽阔广场',observed:[/会堂|礼堂/,/对称|立柱|柱廊|门楼|台阶|红墙|外立面/,/广场/]},
  chencun:{source:'陈皮主题文旅地标',observed:[/陈皮|柑皮|柑果/,/晒|晾晒|竹匾|工坊|古巷|灯笼|玻璃罐|陈列|仓储/]},
  meijiayuan:{source:'骑楼成排围合成长方形集市空地',observed:[/骑楼/,/围合|围绕|包围|环绕|四面|矩形|长方形/,/广场|庭院|空地|大院|集市/]},
  yamen:{source:'灯塔公园和渔船停泊',observed:[/灯塔/,/渔船|渔港|停泊|码头|港湾|海|堤岸|海岸/]},
  zilicun:{source:'多座碉楼散落在水田和荷塘之间',observed:[/(?:(?:多座|几座|多栋|数座|成群|错落|两座|三座).{0,9}碉楼|碉楼群|(?:罗马柱|柱廊|拱券|凉亭|穹顶).{0,12}碉楼|碉楼.{0,12}(?:罗马柱|柱廊|拱券|凉亭|穹顶))/,/水田|稻田|荷塘|稻谷田|池塘|荷花/]},
  xiaoniaotiantang:{source:'榕树独木成林',observed:[/榕树/,/独木成林|气根|榕须/,/鹭鸟|白鹭/,/河|水|岛/]},
  chenshaobai:{source:'两处以白桥相连',observed:[/白桥|白色.{0,3}桥/,/相连|连接|相通/,/两.{0,4}(园|宅|院)/]}
}
const SHORT_NAMES={
  changdi:{anchor:'长堤',aliases:['长堤','长堤风貌街','三十三墟街']},
  renminhuitang:{anchor:'人民会堂',aliases:['人民会堂']},
  yamen:{anchor:'崖',aliases:['崖门渔港','崖南灯塔公园','崖南灯塔','崖门灯塔']},
  chencun:{anchor:'陈皮村',aliases:['陈皮村']},
  zilicun:{anchor:'自力村',aliases:['自力村碉楼群','自力村']},
  meijiayuan:{anchor:'梅家大院',aliases:['梅家大院']},
  chikan:{anchor:'赤坎',aliases:['赤坎古镇','赤坎华侨古镇']},
  guifengshan:{anchor:'圭峰山',aliases:['圭峰山']},
  gulaoshuixiang:{anchor:'古劳水乡',aliases:['古劳水乡','古劳水乡旅游区']},
  'liangqichao-home':{anchor:'梁启超',aliases:['梁启超故居','启超故里','梁启超故居纪念馆','茶坑启超故里']},
  'xinhui-confucian-temple':{anchor:'新会学宫',aliases:['新会学宫','新会博物馆']},
  liyuan:{anchor:'立园',aliases:['立园','开平立园']},
  majianglong:{anchor:'马降龙',aliases:['马降龙','马降龙碉楼群','马降龙碉楼村落']},
  ruishilou:{anchor:'瑞石楼',aliases:['瑞石楼','锦江里','锦江里瑞石楼']},
  'qiaodu-museum':{anchor:'华侨华人博物馆',aliases:['中国侨都华侨华人博物馆','五邑华侨华人博物馆','江门华侨博物馆','侨博馆']},
  liangxi:{anchor:'良溪',aliases:['良溪古村','良溪村']},
  'fuyue-village':{anchor:'浮月村',aliases:['浮月村','台山浮月村']},
  haikoubu:{anchor:'海口埠',aliases:['海口埠','台山海口埠']},
  naqin:{anchor:'那琴半岛',aliases:['那琴半岛','那琴半岛地质海洋公园']},
  'taicheng-old-town':{anchor:'台城',aliases:['台城历史文化街区','台城老街','西门墟']},
  'tangkou-pioneer-bookstore':{anchor:'粮仓书店',aliases:['先锋天下粮仓书店','天下粮仓书店']},
  shibansha:{anchor:'石板沙',aliases:['石板沙','石板沙疍家风情岛']},
  'wufeng-village':{anchor:'五丰村',aliases:['五丰村','五丰村东南亚风情旅游区']},
  'liangzan-home':{anchor:'梁赞',aliases:['梁赞故居']},
  'chensha-memorial':{anchor:'陈白沙',aliases:['陈白沙纪念馆','白沙祠']},
  hengkeng:{anchor:'横坑',aliases:['横坑村','彩虹村','横坑彩虹村']},
  qimingli:{anchor:'启明里',aliases:['启明里','江门启明里','启明里街区']},
  gudou:{anchor:'古兜',aliases:['古兜温泉','古兜温泉小镇','古兜温泉度假区']},
  chuanislands:{anchor:'川岛',aliases:['川岛','上川岛','下川岛','上下川岛']},
  baishuidai:{anchor:'白水带',aliases:['白水带','白水带公园','白水带风景区']},
  chenshaobai:{anchor:'陈少白',aliases:['陈少白故居','白园','莎萝坪']},
  xiaoniaotiantang:{anchor:'小鸟天堂',aliases:['小鸟天堂','鸟的天堂']}
}
const GENERIC_FEATURE=/^(?:.{0,2}|建筑|老建筑|古建筑|风景|自然风光|山水|天空|蓝天|白云|树木|绿树|草地|道路|街道|老街|骑楼|室外|室内|人群|游客|照片|画面|房子|房屋|景色|景点|景区|城市|乡村)$/
const nameKey=value=>value.normalize('NFKC').toLowerCase().replace(/[\s·•・]/g,'')
const phrase=value=>typeof value==='string'&&value.length<=60&&!/[\u0000-\u001f]/.test(value)
const positiveFeature=value=>phrase(value)&&!/(?:没有|无|未见|未能|未发现|未识别|不见|不是|看不清|看不出|看不到|看不见|不确定|疑似|可能|或许|似乎)/.test(value)
const concreteFeature=value=>positiveFeature(value)&&!GENERIC_FEATURE.test(value.trim())
const list=(value,max)=>Array.isArray(value)&&value.length<=max?value:[]

function scenicPoints(knowledge){
  const points=[...knowledge.spots,...knowledge.pois.filter(point=>point.cat==='spot')]
  if(knowledge.pois.some(point=>point.cat==='spot')){
    const seen=new Set(points.map(point=>point.id))
    for(const item of VIKING_PLACES){
      if(!seen.has(item.id)){
        seen.add(item.id)
        points.push(item)
      }
    }
  }
  return points
}

function matchClues(points,clues){
  if(!clues||typeof clues!=='object'||Array.isArray(clues))return []
  const byName=new Map()
  for(const point of points){
    const name=nameKey(point.name)
    const rule=Object.hasOwn(SHORT_NAMES,point.id)?SHORT_NAMES[point.id]:null
    const aliases=rule&&name.includes(nameKey(rule.anchor))?rule.aliases.map(nameKey):[]
    const names=[name,...aliases]
    for(const key of names){
      if(!byName.has(key))byName.set(key,new Set())
      byName.get(key).add(point)
    }
  }
  const uniqueKeys=[...byName.entries()]
    .filter(([key,entries])=>entries.size===1&&key.length>=3)
    .sort((a,b)=>b[0].length-a[0].length)
  const find=name=>{
    if(!phrase(name))return
    const key=nameKey(name)
    const entries=byName.get(key)
    if(entries?.size===1)return entries.values().next().value
  }
  const findSign=name=>{
    const exact=find(name)
    if(exact)return exact
    if(!phrase(name))return
    const key=nameKey(name)
    for(const [alias,entries] of uniqueKeys){
      if(key.includes(alias))return entries.values().next().value
    }
  }
  const signMatches=list(clues.signs,3).map(findSign).filter(Boolean)
  if(signMatches.length)return [...new Set(signMatches)].map(point=>point.id)
  const matches=list(clues.guesses,3).flatMap(guess=>{
    const point=find(guess?.name)
    if(!point)return []
    if(Object.hasOwn(VISUAL_EVIDENCE,point.id)){
      const evidence=VISUAL_EVIDENCE[point.id]
      if(!point.fieldSources?.summary||!point.summary.includes(evidence.source))return []
      const features=list(guess.features,4).filter(positiveFeature).join('\n')
      return evidence.observed.every(pattern=>pattern.test(features))?[point.id]:[]
    }
    const concrete=[...new Set(list(guess.features,4).filter(concreteFeature).map(f=>f.trim()))]
    return concrete.length>=2?[point.id]:[]
  })
  return [...new Set(matches)]
}

function matchReplyGuess(points,clues,reply){
  if(!reply||typeof reply!=='string'||!clues||typeof clues!=='object'||Array.isArray(clues))return []
  const firstLine=reply.split('\n')[0]||''
  if(/(?:不确定|无法确定|看不出|看不清|可能不是|不是江门|疑似)/.test(firstLine))return []
  const byName=new Map()
  for(const point of points){
    const name=nameKey(point.name)
    const rule=Object.hasOwn(SHORT_NAMES,point.id)?SHORT_NAMES[point.id]:null
    const aliases=rule&&name.includes(nameKey(rule.anchor))?rule.aliases.map(nameKey):[]
    for(const key of [name,...aliases]){
      if(!byName.has(key))byName.set(key,new Set())
      byName.get(key).add(point)
    }
  }
  const replyKey=nameKey(firstLine)
  const ids=[]
  for(const guess of list(clues.guesses,3)){
    if(!phrase(guess?.name))continue
    const key=nameKey(guess.name)
    const entries=byName.get(key)
    if(entries?.size!==1)continue
    const point=entries.values().next().value
    const rule=Object.hasOwn(SHORT_NAMES,point.id)?SHORT_NAMES[point.id]:null
    const keys=[nameKey(point.name),...(rule?rule.aliases.map(nameKey):[])]
    if(keys.some(k=>k.length>=2&&replyKey.includes(k)))ids.push(point.id)
  }
  return [...new Set(ids)]
}

module.exports={matchClues,matchReplyGuess,scenicPoints}
