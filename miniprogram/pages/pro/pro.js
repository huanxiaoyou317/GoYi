const user = require('../../services/user')
const request = require('../../services/request')
const sessionOf = () => typeof user.sessionKey === 'function' ? user.sessionKey(request) : ''

Page({
  data: {
    displayName: '旅行者',
    loading: false,
    error: '',
    selectedPlan: '3d',
    plans: [
      { id: '3d', name: '3 日畅游卡', price: '9.9', unit: '/ 3天', tag: '最受欢迎', desc: '贴合周末短途，低于景区单次讲解器租价' },
      { id: '7d', name: '7 日畅游卡', price: '16.9', unit: '/ 7天', tag: '深度慢游', desc: '覆盖江门七区市、碉楼与川岛深度联游' }
    ],
    privileges: [
      { badge: '识', title: '高额度拍照识景', desc: '每日 30 次高清拍照识景，覆盖江门 83+ 官方核实景点与打卡路牌' },
      { badge: '讲', title: '普通话 / 粤语 AI 实时语音讲解', desc: '识景即听地道粤语或普通话语音讲解，替代传统收费讲解器' },
      { badge: '译', title: '面对面粤语方言语音对话', desc: '普通话 ⇄ 粤语实时录音识别、地道口语互译与语音播报' },
      { badge: '规', title: '深度 AI 行程管家', desc: '双 Skill 分层历史讲解、多轮自主改行程、自驾车程油费测算与 5 版回退' }
    ],
    compareRows: [
      { item: '83 景点资料与导览', free: '全量免费', pro: '全量免费' },
      { item: 'AI 行程规划与盲盒', free: '基础规划', pro: '多轮微调 + 油费测算' },
      { item: '千问拍照识景', free: '5 次 / 日', pro: '30 次 / 日（演示已开）' },
      { item: '普通话 / 粤语讲解', free: '7 处固定导览', pro: '83+ 景点实时 AI 播报' },
      { item: '粤语方言面对面', free: '基础文字互译', pro: '语音识别 + 互译播报' }
    ],
    limits: [
      { title: '拍照识景与隐私', desc: '当前演示版每日上限 30 次；照片仅实时识别，不读取定位、不保存原图' },
      { title: '行程路线与版本', desc: '最长 30 天，每条行程最多 100 个地点，支持最多 5 个历史版本回退' },
      { title: '记账与清单', desc: '每条行程最多 200 笔账单、200 个清单项' },
      { title: '受邀同行成员', desc: '每条行程最多 10 名成员，受邀成员按共享范围只读查看' },
      { title: '行程备忘', desc: '每人最多 20 条未到期备忘，支持关联具体行程与日期时间提醒' }
    ]
  },
  selectPlan(e) {
    const id = e.currentTarget.dataset.id
    if (id) this.setData({ selectedPlan: id })
  },
  onShow() { this.hidden = false; return this.connect() },
  onHide() {
    this.hidden = true; this.loadVersion = (this.loadVersion || 0) + 1
    const s = sessionOf(), clear = !s || this.sessionKey !== s
    if (clear) this.sessionKey = ''
    this.setData({ loading: false, ...(clear ? { displayName: '旅行者' } : {}) })
  },
  onUnload() { this.onHide() },
  async connect() {
    if (this.hidden) return
    const version = this.loadVersion = (this.loadVersion || 0) + 1
    const s = sessionOf(), keep = Boolean(s && this.sessionKey === s && this.data.displayName)
    if (!keep) this.setData({ displayName: '旅行者', loading: true, error: '' })
    else this.setData({ error: '' })
    try {
      const me = await user.me()
      if (version === this.loadVersion) {
        this.sessionKey = sessionOf()
        this.setData({
          displayName: me.clearing ? '旅行者' : me.displayName,
          error: me.clearing ? '正在清除数据，请到“我的”继续清理' : ''
        })
      }
    } catch (e) {
      if (version === this.loadVersion) {
        this.sessionKey = ''
        this.setData({ displayName: '旅行者', error: e.message })
      }
    } finally {
      if (version === this.loadVersion) this.setData({ loading: false })
    }
  }
})
