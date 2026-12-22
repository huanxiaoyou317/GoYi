const request=require('../services/request')
const user=require('../services/user')
const {tripInput,resolveLocations,withCustomOrigin,loadRoads,mapPoint,sample,tripScale,validGcj02,INTRO_MS,HOLD_MS}=require('./film')

const {readSavedRoute}=require('../utils/saved-driving-route')
const carIcon='/playback/assets/car.png'
const pinIcon='/playback/assets/pin.png'
const BASE_COLOR='#a8c0bf'
const ACTIVE_COLOR='#1fa89e'
const DONE_COLOR='#12847c'
const ORIGIN_PRESETS=[
  {name:'江门站',district:'新会区',location:{lat:22.5023,lng:113.0686,coordinateSystem:'GCJ-02'}},
  {name:'江门东站',district:'江海区',location:{lat:22.5818,lng:113.1065,coordinateSystem:'GCJ-02'}},
  {name:'开平南站',district:'开平市',location:{lat:22.3408,lng:112.7115,coordinateSystem:'GCJ-02'}},
  {name:'台山站',district:'台山市',location:{lat:22.2636,lng:112.8157,coordinateSystem:'GCJ-02'}}
]

function shortName(name){
  const text=String(name||'').trim()
  return text.length>8?text.slice(0,8)+'…':text
}

function segmentInfo(leg){
  return {
    from:leg.from.roadName||leg.from.name,
    to:leg.to.roadName||leg.to.name,
    estimate:leg.road?.driveEstimate||'暂无驾车估算'
  }
}

function segmentKey(seg){
  return seg?seg.from+'|'+seg.to+'|'+seg.estimate:''
}

Page({
  data:{
    loading:true,
    empty:false,
    error:'',
    markers:[],
    lines:[],
    center:null,
    scale:15,
    skew:38,
    statusDay:'',
    statusText:'',
    segment:null,
    segmentState:'entering',
    finished:false,
    originLabel:'',
    showOriginPanel:false,
    originPresets:ORIGIN_PRESETS,
    originQuery:'',
    originResults:[],
    originSearching:false,
    originError:''
  },

  onLoad(options){
    this.source=options||{}
    this.token=0
    this.runToken=0
    this.activeLegRunId=0
    this.activeDrive=null
    this.tripScale=15
    this.camLat=null
    this.camLng=null
    this.camTarget=null
    this.liveCarPos=null
    this.lastInterpolateAt=0
    this.lastCamTickAt=0
    this.roadCache=new Map()
    this.placeCache=new Map()
    this.timers=[]
    this.driveTimer=null
    this.camTimer=null
    this.segmentTimer=null
    this.currentSegmentKey=''
    this.segmentLeavingAt=0
  },

  async onShow(){
    const token=++this.token
    this.stopAnimation()
    this.setData({loading:true,empty:false,error:'',finished:false,segment:null,segmentState:'entering'})
    try{
      await user.me(true)
      if(token!==this.token)return
      const {draft,trip}=this.source
      let route=null
      if(draft){
        const history=await request.call('chat.history',{})
        route=history?.messages?.find(m=>m.id===draft)?.draft
      }else if(trip){
        route=await request.call('trip.get',{id:trip})
      }
      if(token!==this.token)return
      if(!route?.days?.length||route.target){
        throw new Error('请回到行程中，打开一份完整的规划。')
      }
      const key=[user.sessionKey(),draft||trip,route.version||0].join('/')
      if(key!==this.key){
        this.roadCache.clear()
        this.placeCache.clear()
        this.key=key
      }
      const saved=trip?readSavedRoute(user.sessionKey(),route,0):null
      const raw=tripInput(route,saved)
      const resolvedNodes=await resolveLocations(request.call,raw.nodes,this.placeCache)
      if(token!==this.token)return
      this.baseNodes=resolvedNodes
      const nodes=this.customOrigin?withCustomOrigin(resolvedNodes,this.customOrigin):resolvedNodes
      const originNode=nodes.find(n=>n.isOrigin)
      this.setData({originLabel:originNode?shortName(originNode.name):''})
      if(!nodes.length||!nodes.some(n=>!n.isOrigin)){
        this.nodes=[]
        this.legs=[]
        this.setData({loading:false,empty:true,markers:[],lines:[],center:null})
        return
      }
      const legs=nodes.length>=2?await loadRoads(request.call,nodes,this.roadCache):[]
      if(token!==this.token)return
      if(nodes.length>=2&&!legs.some(leg=>leg.road)){
        throw new Error('暂未获取到真实道路轨迹，请稍后重试')
      }
      this.prepareAndPlay(nodes,legs)
    }catch(e){
      if(this.token===token){
        this.setData({loading:false,error:e.message||'行程加载失败，请重试'})
      }
    }
  },

  onHide(){
    this.token++
    this.stopAnimation()
  },

  onUnload(){
    this.onHide()
    this.roadCache.clear()
    this.placeCache.clear()
  },

  clearSegmentTimer(){
    if(this.segmentTimer){
      clearTimeout(this.segmentTimer)
      this.segmentTimer=null
    }
  },

  stopAnimation(){
    this.runToken++
    this.activeLegRunId=0
    this.activeDrive=null
    this.camTarget=null
    this.liveCarPos=null
    this.currentSegmentKey=''
    this.segmentLeavingAt=0
    this.clearSegmentTimer()
    if(this.timers){
      this.timers.forEach(id=>clearTimeout(id))
      this.timers=[]
    }
    if(this.driveTimer){
      clearTimeout(this.driveTimer)
      this.driveTimer=null
    }
    if(this.camTimer){
      clearTimeout(this.camTimer)
      this.camTimer=null
    }
  },

  schedule(fn,ms){
    const id=setTimeout(()=>{
      this.timers=this.timers.filter(t=>t!==id)
      fn()
    },ms)
    this.timers.push(id)
    return id
  },

  buildPins(nodes){
    return nodes.map((n,i)=>({
      id:i+1,
      ...mapPoint(n.location),
      iconPath:pinIcon,
      width:20,
      height:26,
      zIndex:2,
      title:n.name,
      label:{
        content:n.isOrigin?'起':n.number+' '+shortName(n.name),
        color:'#15575b',
        bgColor:'#ffffff',
        borderRadius:8,
        padding:3,
        fontSize:11
      }
    }))
  },

  buildLines(legs,activeIndex=-1){
    const baseLines=[]
    this.legLineIndex=new Map()
    for(const leg of legs){
      if(!leg.road)continue
      this.legLineIndex.set(leg.index,baseLines.length)
      const color=leg.index<activeIndex?DONE_COLOR:leg.index===activeIndex?ACTIVE_COLOR:BASE_COLOR
      const width=leg.index<activeIndex?5:leg.index===activeIndex?6:4
      baseLines.push({
        points:leg.road.line,
        width,
        color
      })
    }
    return baseLines
  },

  prepareAndPlay(nodes,legs){
    this.nodes=nodes
    this.legs=legs
    this.pins=this.buildPins(nodes)
    this.visitCount=nodes.filter(n=>!n.isOrigin).length||nodes.length
    this.tripScale=tripScale(legs)

    if(!legs.length){
      const single=nodes[0]
      this.setData({
        loading:false,
        empty:false,
        error:'',
        markers:this.pins,
        lines:[],
        center:mapPoint(single.location),
        scale:15,
        skew:38,
        statusDay:'第 '+single.day+' 天',
        statusText:single.name,
        segment:null,
        segmentState:'entering',
        finished:false
      })
      return
    }

    this.startPlayback()
  },

  beginSegmentExit(runId){
    if(runId!==this.runToken||!this.data.segment||this.data.segmentState==='leaving')return
    this.clearSegmentTimer()
    this.segmentLeavingAt=Date.now()
    this.setData({segmentState:'leaving'})
  },

  showSegment(next,runId){
    if(runId!==this.runToken)return
    if(!next){
      this.clearSegmentTimer()
      this.currentSegmentKey=''
      this.setData({segment:null,segmentState:'entering'})
      return
    }
    const key=segmentKey(next)
    if(key===this.currentSegmentKey&&this.data.segmentState==='visible')return
    this.clearSegmentTimer()

    const enterNew=()=>{
      if(runId!==this.runToken)return
      this.currentSegmentKey=key
      this.setData({segment:next,segmentState:'entering'},()=>{
        if(runId!==this.runToken)return
        this.segmentTimer=setTimeout(()=>{
          this.segmentTimer=null
          if(runId===this.runToken)this.setData({segmentState:'visible'})
        },32)
      })
    }

    if(!this.data.segment){
      enterNew()
    }else if(this.data.segmentState==='leaving'){
      const remaining=Math.max(0,200-(Date.now()-this.segmentLeavingAt))
      if(remaining>0){
        this.segmentTimer=setTimeout(()=>{
          this.segmentTimer=null
          enterNew()
        },remaining)
      }else{
        enterNew()
      }
    }else{
      this.segmentLeavingAt=Date.now()
      this.setData({segmentState:'leaving'})
      this.segmentTimer=setTimeout(()=>{
        this.segmentTimer=null
        enterNew()
      },200)
    }
  },

  startPlayback(){
    if(!this.nodes?.length||!this.legs?.length)return
    this.stopAnimation()
    const runId=++this.runToken
    const firstRoadLeg=this.legs.find(leg=>leg.road)
    const initialCar=firstRoadLeg?sample(firstRoadLeg.road,0):{point:mapPoint(this.nodes[0].location),rotate:0}
    const carMarker={
      id:0,
      ...initialCar.point,
      rotate:initialCar.rotate,
      iconPath:carIcon,
      width:25,
      height:34,
      anchor:{x:0.5,y:0.5},
      zIndex:10
    }
    const markers=[...this.pins,carMarker]
    const lines=this.buildLines(this.legs,-1)
    this.camLat=initialCar.point.latitude
    this.camLng=initialCar.point.longitude
    this.camTarget=initialCar.point
    this.liveCarPos=null
    this.activeDrive=null
    this.setData({
      loading:false,
      empty:false,
      error:'',
      markers,
      lines,
      center:initialCar.point,
      scale:this.tripScale,
      skew:38,
      statusDay:'第 '+this.nodes[0].day+' 天',
      statusText:this.nodes[0].name,
      segment:null,
      segmentState:'entering',
      finished:false
    },()=>{
      if(runId!==this.runToken)return
      this.showSegment(segmentInfo(this.legs[0]),runId)
      this.startCameraPump(runId)
      this.schedule(()=>{
        if(runId===this.runToken)this.runLeg(0,runId)
      },INTRO_MS)
    })
  },

  startCameraPump(runId){
    if(this.camTimer){
      clearTimeout(this.camTimer)
      this.camTimer=null
    }
    this.lastCamTickAt=Date.now()
    const tick=()=>{
      if(runId!==this.runToken)return
      const now=Date.now()
      const dt=Math.min(120,Math.max(16,now-this.lastCamTickAt))
      this.lastCamTickAt=now
      let target=this.camTarget
      if(this.liveCarPos&&now-this.lastInterpolateAt<300){
        target=this.liveCarPos
      }else if(this.activeDrive){
        const progress=Math.min(1,(now-this.activeDrive.startedAt)/this.activeDrive.durationMs)
        target=sample(this.activeDrive.road,progress,true).point
      }
      if(!target||!Number.isFinite(this.camLat)||!Number.isFinite(this.camLng)){
        this.camTimer=setTimeout(tick,33)
        return
      }
      const alpha=1-Math.exp(-dt/180)
      const nextLat=this.camLat+(target.latitude-this.camLat)*alpha
      const nextLng=this.camLng+(target.longitude-this.camLng)*alpha
      if(Math.abs(nextLat-this.camLat)<1e-6&&Math.abs(nextLng-this.camLng)<1e-6){
        this.camTimer=setTimeout(tick,33)
        return
      }
      this.camLat=nextLat
      this.camLng=nextLng
      const t0=Date.now()
      this.setData({'center.latitude':nextLat,'center.longitude':nextLng},()=>{
        if(runId!==this.runToken)return
        const wait=Math.max(8,33-(Date.now()-t0))
        this.camTimer=setTimeout(tick,wait)
      })
    }
    this.camTimer=setTimeout(tick,33)
  },

  onInterpolatePoint(e){
    const detail=e?.detail||{}
    if(detail.markerId!==0||this.activeLegRunId!==this.runToken)return
    if(!Number.isFinite(detail.latitude)||!Number.isFinite(detail.longitude))return
    this.lastInterpolateAt=Date.now()
    this.liveCarPos={latitude:detail.latitude,longitude:detail.longitude}
  },

  runLeg(index,runId){
    if(runId!==this.runToken)return
    const leg=this.legs[index]
    if(!leg)return
    if(!leg.road){
      this.arrive(index,runId)
      return
    }

    const carIdx=this.pins.length
    const startPoint=leg.road.line[0]
    const initial=sample(leg.road,0)

    let settled=false
    const finishLeg=()=>{
      if(settled||runId!==this.runToken)return
      settled=true
      this.activeLegRunId=0
      this.activeDrive=null
      if(this.driveTimer){
        clearTimeout(this.driveTimer)
        this.driveTimer=null
      }
      this.arrive(index,runId)
    }

    const startFallback=()=>{
      if(settled||runId!==this.runToken)return
      const t0=Date.now()
      const step=()=>{
        if(settled||runId!==this.runToken)return
        const frameStart=Date.now()
        const progress=Math.min(1,(frameStart-t0)/leg.durationMs)
        const s=sample(leg.road,progress)
        this.liveCarPos=s.point
        this.lastInterpolateAt=frameStart
        this.setData({
          ['markers['+carIdx+'].latitude']:s.point.latitude,
          ['markers['+carIdx+'].longitude']:s.point.longitude,
          ['markers['+carIdx+'].rotate']:s.rotate
        },()=>{
          if(settled||runId!==this.runToken)return
          if(progress>=1){
            finishLeg()
          }else{
            const wait=Math.max(8,33-(Date.now()-frameStart))
            this.driveTimer=setTimeout(step,wait)
          }
        })
      }
      this.driveTimer=setTimeout(step,33)
    }

    this.camTarget=startPoint
    this.liveCarPos=null
    this.showSegment(segmentInfo(leg),runId)
    this.setData({
      statusDay:'第 '+leg.to.day+' 天',
      statusText:'前往 '+leg.to.name,
      lines:this.buildLines(this.legs,index),
      ['markers['+carIdx+'].latitude']:startPoint.latitude,
      ['markers['+carIdx+'].longitude']:startPoint.longitude,
      ['markers['+carIdx+'].rotate']:initial.rotate
    },()=>{
      if(runId!==this.runToken)return
      this.schedule(()=>{
        if(settled||runId!==this.runToken)return
        const startedAt=Date.now()
        this.activeLegRunId=runId
        this.activeDrive={road:leg.road,startedAt,durationMs:leg.durationMs}
        this.schedule(()=>{
          if(!settled&&runId===this.runToken)finishLeg()
        },leg.durationMs+1500)

        try{
          const ctx=wx.createMapContext('filmMap',this)
          if(typeof ctx.moveAlong!=='function'){
            startFallback()
            return
          }
          ctx.moveAlong({
            markerId:0,
            path:leg.road.line,
            autoRotate:true,
            duration:leg.durationMs,
            precision:10,
            success:()=>{
              if(settled||runId!==this.runToken)return
              const elapsed=Date.now()-startedAt
              const wait=elapsed<leg.durationMs*0.65?Math.max(0,leg.durationMs-elapsed):0
              if(wait>0)this.schedule(finishLeg,wait)
              else finishLeg()
            },
            fail:()=>{
              startFallback()
            }
          })
        }catch(_){
          startFallback()
        }
      },120)
    })
  },

  arrive(index,runId){
    if(runId!==this.runToken)return
    const leg=this.legs[index]
    const label=leg.to.isOrigin?leg.to.name:'第 '+leg.to.number+' 站 · '+leg.to.name
    this.activeDrive=null
    this.liveCarPos=null
    const update={
      statusDay:'第 '+leg.to.day+' 天',
      statusText:label
    }
    const seg=segmentInfo(leg)
    if(!this.data.segment||segmentKey(seg)!==this.currentSegmentKey){
      this.showSegment(seg,runId)
    }
    if(leg.road){
      const endPoint=leg.road.line[leg.road.line.length-1]
      const endSample=sample(leg.road,1)
      const carIdx=this.pins.length
      const lineIdx=this.legLineIndex.get(index)
      if(lineIdx!==undefined){
        update['lines['+lineIdx+'].color']=DONE_COLOR
        update['lines['+lineIdx+'].width']=5
      }
      update['markers['+carIdx+'].latitude']=endPoint.latitude
      update['markers['+carIdx+'].longitude']=endPoint.longitude
      update['markers['+carIdx+'].rotate']=endSample.rotate
      this.camTarget=endPoint
    }
    this.setData(update)

    if(index+1<this.legs.length){
      this.schedule(()=>{
        this.beginSegmentExit(runId)
      },Math.max(0,HOLD_MS-200))
    }

    this.schedule(()=>{
      if(runId!==this.runToken)return
      if(index+1<this.legs.length){
        this.runLeg(index+1,runId)
      }else{
        this.setData({
          statusDay:'全程共 '+this.visitCount+' 站',
          statusText:'行程路线预演完成',
          finished:true
        })
        this.schedule(()=>{
          if(runId===this.runToken&&this.camTimer){
            clearTimeout(this.camTimer)
            this.camTimer=null
          }
        },600)
      }
    },HOLD_MS)
  },

  noop(){},

  openOriginPanel(){
    this.setData({showOriginPanel:true,originError:''})
  },

  closeOriginPanel(){
    this.setData({showOriginPanel:false,originError:'',originResults:[]})
  },

  onOriginInput(e){
    this.setData({originQuery:e.detail.value,originError:''})
  },

  async searchOrigin(){
    if(this.data.originSearching)return
    const keyword=String(this.data.originQuery||'').trim()
    if(!keyword){this.setData({originError:'请输入出发地名称（如酒店、车站）'});return}
    this.setData({originSearching:true,originError:'',originResults:[]})
    try{
      const res=await request.call('place.search',{keyword:keyword.slice(0,40),district:'江门市',limit:5})
      const items=(res&&res.items)||[]
      this.setData({originSearching:false,originResults:items,originError:items.length?'':'未找到匹配地点，请换个关键词试试'})
    }catch(e){
      this.setData({originSearching:false,originError:e.message||'搜索失败，请稍后重试'})
    }
  },

  pickOriginPreset(e){
    const preset=ORIGIN_PRESETS[Number(e.currentTarget.dataset.i)]
    if(!preset)return
    this.applyCustomOrigin(preset)
  },

  chooseOriginCandidate(e){
    const item=(this.data.originResults||[])[Number(e.currentTarget.dataset.i)]
    if(!item||!validGcj02(item.location))return
    this.applyCustomOrigin({name:item.name,district:item.district||'江门市',location:item.location})
  },

  locateOrigin(){
    if(typeof wx.getLocation!=='function'){
      this.setData({originError:'当前环境不支持定位，请在下方搜索出发地或选择常用枢纽。'})
      return
    }
    this.setData({originError:'正在定位当前位置…'})
    wx.getLocation({
      type:'gcj02',
      success:res=>{
        const loc={lat:res.latitude,lng:res.longitude,coordinateSystem:'GCJ-02'}
        if(!validGcj02(loc)){
          this.setData({originError:'定位坐标超出范围，请手动搜索出发地。'})
          return
        }
        this.applyCustomOrigin({name:'当前定位',district:'江门市',location:loc})
      },
      fail:()=>{
        this.setData({originError:'未获取到定位权限，请在下方搜索出发地或点常用枢纽。'})
      }
    })
  },

  clearCustomOrigin(){
    this.customOrigin=null
    this.setData({showOriginPanel:false,originResults:[],originError:''})
    this.rebuildWithOrigin(null)
  },

  applyCustomOrigin(origin){
    this.customOrigin=origin
    this.setData({showOriginPanel:false,originResults:[],originError:'',originQuery:origin.name})
    this.rebuildWithOrigin(origin)
  },

  async rebuildWithOrigin(origin){
    if(!this.baseNodes?.length)return
    const token=++this.token
    this.stopAnimation()
    const nodes=origin?withCustomOrigin(this.baseNodes,origin):withCustomOrigin(this.baseNodes,null)
    const originNode=nodes.find(n=>n.isOrigin)
    this.setData({loading:true,error:'',finished:false,originLabel:originNode?shortName(originNode.name):''})
    try{
      const legs=nodes.length>=2?await loadRoads(request.call,nodes,this.roadCache):[]
      if(token!==this.token)return
      if(nodes.length>=2&&!legs.some(leg=>leg.road)){
        throw new Error('暂未获取到从该出发点出发的道路轨迹，请更换出发点或重试')
      }
      this.prepareAndPlay(nodes,legs)
    }catch(e){
      if(this.token===token){
        this.setData({loading:false,error:e.message||'重新规划预演路线失败，请重试'})
      }
    }
  },

  replay(){
    this.startPlayback()
  },

  retry(){
    this.onShow()
  }
})
