const D = require('../../data/spot-data.js')
const { GUIDE_SPOTS } = require('../../data/guide-spots.js')
const ASSETS = require('./narration-assets.js')
const PK = require('../../data/poi-knowledge.js')

// 专题对应的详情页首屏渐变底色
const HERO_BG = ['linear-gradient(165deg, #EAF4FC, #FFFFFF)', 'linear-gradient(165deg, #FDF6DC, #FFFFFF)']

function fmt(s) {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return m + ':' + (sec < 10 ? '0' + sec : sec)
}

Page({
  data: {
    spot: null,
    notFound: false,
    demo: true,
    audioReady:false,
    audioError:false,
    miniPlayer:false,
    heroBg: '',
    topicTitle: '',
    nearby: [],
    nearbyTitle: '周边顺路',
    siblings: [],
    pstate: 'idle', // idle | loading | playing | paused | ended
    pos: 0,
    dur: 60,
    posText: '0:00',
    durText: '1:00',
    srcOpen: false,
    sources: [],
    sourceCount: 0
  },

  onLoad(query) {
    // 兼容 scene 短码(景点码):scene=短码即景点
    // 真机扫码 scene 可能被 URL 编码(甚至两次),也可能带附加参数(如 CD&ch=qr):取首段、去空白、统一大写
    let id = query.id
    if (!id && query.scene) {
      // Ignore attached parameters before decoding; a malformed tracking value
      // must not prevent a valid short code from opening its public spot.
      let code = String(query.scene).split(/&|%26|%2526/i)[0]
      for(let i=0;i<2;i++){
        try{code=decodeURIComponent(code)}catch(_){break}
      }
      code = code.trim().toUpperCase()
      const hit = D.SPOTS.find((s) => s.sceneCode === code)
      if (hit) id = hit.id
    }
    const spot = GUIDE_SPOTS.find((s) => s.id === id)
    if (!spot) {
      this.setData({ notFound: true })
      return
    }
    const asset = ASSETS[id] || {}
    const demo = !asset.audioPath
    const dur = asset.durationSeconds || spot.narration?.durationSeconds || 0
    const sources = []
    spot.works.forEach((w) => w.sources.forEach((s) => {
      if(!sources.some(source=>source.label===s.label && source.url===s.url))sources.push(s)
    }))

    // 详情页扩展数据:信息栅格/周边顺路/同专题
    const topic = D.TOPICS.find((t) => t.id === spot.topic)
    const local = PK.POIS.filter((p) => p.district === spot.district)
    const preferred = [local.find(p=>p.cat==='spot'),local.find(p=>p.cat==='food')].filter(Boolean)
    let nearby = preferred.concat(local.filter(p=>!preferred.includes(p))).slice(0,3)
    if (!nearby.length) nearby = PK.POIS.filter((p) => p.cat === 'traffic').slice(0, 2)
    const siblings = GUIDE_SPOTS.filter((s) => s.topic === spot.topic && s.id !== spot.id)

    this.setData({
      spot,
      demo,
      dur,
      durText: fmt(dur),
      sources,
      sourceCount: sources.length,
      heroBg: HERO_BG[spot.topic % HERO_BG.length],
      topicTitle: topic ? topic.title : '',
      nearby,
      nearbyTitle: local.length ? '周边顺路' : '交通和联游提示',
      siblings
    })
    wx.setNavigationBarTitle({ title: spot.name })

    if (!demo) this.initAudio(asset.audioPath)
  },

  // ---------- 播放器 ----------
  initAudio(src) {
    this._dragging=false
    const audio = wx.createInnerAudioContext()
    this.audio = audio
    const current = () => this.audio === audio
    const duration = () => {
      if(current() && audio.duration>0)this.setData({audioReady:true,dur:audio.duration,durText:fmt(audio.duration)})
    }
    audio.onPlay(() => {
      if(!current())return
      if(this._hidden){audio.pause();return}
      duration();this.setData({ pstate:'playing' })
    })
    audio.onPause(() => {if(current())this.setData({ pstate:'paused' })})
    audio.onEnded(() => {if(current())this.setData({ pstate:'ended',pos:this.data.dur,posText:fmt(this.data.dur) })})
    audio.onCanplay(duration)
    audio.onError(() => {
      if(!current())return
      this._dragging=false
      this.setData({ pstate:'idle',pos:0,posText:'0:00',audioError:true,audioReady:false })
      wx.showToast({ title: '音频暂时无法播放', icon: 'none' })
    })
    audio.onTimeUpdate(() => {
      if(!current())return
      duration()
      if (this.data.pstate === 'playing' && !this._dragging) {
        this.setData({ pos: this.audio.currentTime, posText: fmt(this.audio.currentTime) })
      }
    })
    audio.src = src
  },

  onReady() {
    if (this.data.demo || !this.createIntersectionObserver) return
    this.playerObserver=this.createIntersectionObserver()
    this.playerObserver.relativeToViewport().observe('.player',r=>this.setData({miniPlayer:r.intersectionRatio===0}))
  },
  toggle() {
    if (!this.audio || this.data.demo || this._hidden) return
    if (this.data.pstate === 'playing') { this.audio.pause();return }
    if (this.data.pstate === 'loading') return
    if (this.data.pstate === 'ended') {this.audio.seek(0);this.setData({pos:0,posText:'0:00'})}
    this.setData({pstate:'loading',audioError:false})
    this.audio.play()
  },
  retryAudio() {
    if(this.audio)this.audio.destroy()
    const asset=ASSETS[this.data.spot.id]
    if(!asset || !asset.audioPath)return
    this.setData({audioError:false,audioReady:false,pstate:'idle'})
    this.initAudio(asset.audioPath)
    this.toggle()
  },

  onDrag(e) {
    if(!this.audio || !this.data.audioReady || this._hidden)return
    this._dragging = true
    this.setData({ pos: e.detail.value, posText: fmt(e.detail.value) })
  },
  onSeek(e) {
    if(!this.audio || !this.data.audioReady || this._hidden)return
    this._dragging = false
    this.setData({ pos: e.detail.value, posText: fmt(e.detail.value) })
    if(this.data.pstate==='ended' && e.detail.value<this.data.dur)this.setData({pstate:'paused'})
    if (this.audio) this.audio.seek(e.detail.value)
  },

  // ---------- 其他 ----------
  toggleSources() {
    this.setData({ srcOpen: !this.data.srcOpen })
  },
  copySource(e) {
    const url = e.currentTarget.dataset.url
    if (!url || e.currentTarget.dataset.status !== 'verified') {
      wx.showToast({ title: '来源待核,暂无链接', icon: 'none' })
      return
    }
    wx.setClipboardData({ data: url, success: () => wx.showToast({ title: '链接已复制', icon: 'none' }) })
  },
  backToList() {
    wx.switchTab({ url: '/pages/explore/explore' })
  },

  // ---------- 详情页扩展 ----------
  goNav() {
    const s = this.data.spot
    if (!s.location || s.location.verified !== true) return
    wx.openLocation({
      latitude: s.location.lat,
      longitude: s.location.lng,
      name: s.name,
      address: s.district + ' · ' + s.name,
      scale: 16
    })
  },
  copyTranscript() {
    wx.setClipboardData({
      data: this.data.spot.narration.transcript,
      success: () => wx.showToast({ title: '讲解词已复制', icon: 'none' })
    })
  },
  // 「问助手」:带问题切到旅行助手并预填输入框(ai.onShow 消费)
  askAI(e) {
    wx.setStorageSync('jm_ask', '帮我介绍一下' + e.currentTarget.dataset.n)
    wx.switchTab({ url: '/pages/ai/ai' })
  },
  openSibling(e) {
    wx.redirectTo({ url: '/pages/spot/spot?id=' + e.currentTarget.dataset.id })
  },

  onShareAppMessage() {
    const s = this.data.spot
    if(!s)return {title:'Go 邑 · 景点导览',path:'/pages/explore/explore'}
    return {
      title: `「${s.name}」${s.narration ? '粤语讲解' : '影视取景'} · Go 邑`,
      path: '/pages/spot/spot?id=' + s.id
    }
  },

  onShow() { this._hidden=false },
  onHide() {
    this._hidden=true
    this._dragging=false
    if(this.audio){this.audio.pause();if(this.data.pstate==='loading')this.setData({pstate:'paused'})}
  },
  onUnload() {
    this._hidden=true
    if(this.playerObserver)this.playerObserver.disconnect()
    if (this.audio) {
      this.audio.destroy()
      this.audio = null
    }
  }
})
