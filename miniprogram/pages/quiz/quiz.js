const D = require('../../utils/data.js')

Page({
  data: {
    step: 0,
    steps:['同行伙伴','旅行兴趣','期待体验','出游节奏','特别关照','这次出发'],
    guide:['先认识你的同行伙伴，帮助我判断是否适合亲子路线。','选择真正感兴趣的主题，后续路线会优先参考这些偏好。','告诉我你想遇见的小惊喜，给旅程留一点探索空间。','选出希望避开的情况，帮助我调整节奏和区域。','这些选择可随时修改；无障碍、宠物等条件仍需出发前向场所确认。','最后补充这次出发的信息；还没决定的部分，可以交给小Goo继续问你。'],
    trip:{},
    regions:['江门全市','蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市'],
    spans:[{v:0.5,t:'半天'},{v:1,t:'1 天'},{v:2,t:'2 天'},{v:3,t:'3 天'}],
    transports:[{v:'drive',t:'自驾'},{v:'transit',t:'公共交通'},{v:'walk',t:'步行'},{v:'taxi',t:'打车'},{v:'mixed',t:'混合出行'}],
    picons: [],
    q1: D.QUIZ[0],
    q2: D.QUIZ[1].options.map((o) => ({ ...o, v: 0 })),
    q3: { options: D.QUIZ[2].options.map((o) => ({ ...o, on: false })), sub: D.QUIZ[2].sub },
    q4: D.QUIZ[3].options.map((l) => ({ label: l, on: false })),
    q5: D.QUIZ[4].options.map((o) => ({ ...o, on: false })),
    answers: {
      who: { idx: -1 },
      expect: {},
      surprise: [],
      annoy: [],
      care: []
    },
    canNext: true
  },

  onLoad() {
    const a=wx.getStorageSync('quiz_answers')||{}
    this.setData({
      'answers.who.idx':D.QUIZ[0].options.indexOf(a.who),
      q2:this.data.q2.map(o=>({...o,v:[45,75,100].includes(a.expect?.[o.label])?a.expect[o.label]:0})),
      'q3.options':this.data.q3.options.map(o=>({...o,on:(a.surprise||[]).includes(o.label)})),
      q4:this.data.q4.map(o=>({...o,on:(a.annoy||[]).includes(o.label)})),
      q5:this.data.q5.map(o=>({...o,on:(a.care||[]).includes(o.label)})),
      trip:a.trip||{}
    })
    this.syncPicons()
  },
  pickWho(e){this.setData({'answers.who.idx':Number(e.currentTarget.dataset.i)})},
  pickTrip(e){const {key,value}=e.currentTarget.dataset;this.setData({['trip.'+key]:this.data.trip[key]===value?'':value})},
  pickDate(e){this.setData({'trip.startDate':e.detail.value,'trip.datePending':false})},
  datePending(){this.setData({'trip.startDate':'','trip.datePending':!this.data.trip.datePending})},

  syncPicons() {
    // 进度越靠后，胶囊里的小图标越多
    const n = (this.data.step + 1) * 2
    this.setData({ picons: D.QUIZ_ICONS.slice(0, n) })
  },

  // ---------- 第1题 ----------
  onSlide(e) {
    this.setData({ 'answers.who.idx': e.detail.value })
  },

  // ---------- 第2题 ----------
  tapExpect(e) {
    const i = e.currentTarget.dataset.i
    const cur = this.data.q2[i].v
    const next = cur > 0 ? 0 : 100
    this.setData({ [`q2[${i}].v`]: next })
    const expect = {}
    this.data.q2.forEach((o) => {
      if (o.v > 0) expect[o.label] = o.v
    })
    this.setData({ 'answers.expect': expect })
  },

  // ---------- 第3题 ----------
  toggleBubble(e) {
    const i = e.currentTarget.dataset.i
    const on = !this.data.q3.options[i].on
    this.setData({ [`q3.options[${i}].on`]: on })
    const surprise = this.data.q3.options.filter((o) => o.on).map((o) => o.label)
    this.setData({ 'answers.surprise': surprise })
  },

  // ---------- 第4题 ----------
  toggleStrike(e) {
    const v = e.currentTarget.dataset.v
    const i = this.data.q4.findIndex((o) => o.label === v)
    this.setData({ [`q4[${i}].on`]: !this.data.q4[i].on })
    this.setData({ 'answers.annoy': this.data.q4.filter((o) => o.on).map((o) => o.label) })
  },

  // ---------- 第5题 ----------
  toggleCare(e) {
    const i = e.currentTarget.dataset.i
    this.setData({ [`q5[${i}].on`]: !this.data.q5[i].on })
    this.setData({ 'answers.care': this.data.q5.filter((o) => o.on).map((o) => o.label) })
  },

  // ---------- 流程 ----------
  next() {
    if (this.data.step >= 5) {
      this.finish()
      return
    }
    this.setData({ step: this.data.step + 1 })
    this.syncPicons()
  },
  prev() {
    if (this.data.step === 0) return
    this.setData({ step: this.data.step - 1 })
    this.syncPicons()
  },
  skip() {
    const step=this.data.step
    if(step===0)this.setData({'answers.who.idx':-1})
    if(step===1)this.setData({q2:this.data.q2.map(o=>({...o,v:0}))})
    if(step===2)this.setData({'q3.options':this.data.q3.options.map(o=>({...o,on:false}))})
    if(step===3)this.setData({q4:this.data.q4.map(o=>({...o,on:false}))})
    if(step===4)this.setData({q5:this.data.q5.map(o=>({...o,on:false}))})
    if(step===5)this.setData({trip:{}})
    this.next()
  },
  finish() {
    const q2 = this.data.q2
    const expect = {}
    q2.forEach((o) => {
      if (o.v > 0) expect[o.label] = o.v
    })
    const answers = {
      who: D.QUIZ[0].options[this.data.answers.who.idx] || '',
      expect,
      surprise: this.data.q3.options.filter((o) => o.on).map((o) => o.label),
      annoy: this.data.q4.filter((o) => o.on).map((o) => o.label),
      care: this.data.q5.filter((o) => o.on).map((o) => o.label),
      trip: this.data.trip
    }
    wx.setStorageSync('quiz_answers', answers)
    wx.setStorageSync('taste_done', true)
    wx.redirectTo({ url: '/pages/result/result' })
  }
})
