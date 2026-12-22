// ---------- 偏好问卷 ----------
const QUIZ = [
  {
    key: 'who',
    title: '这趟旅行，你想和谁一起出发？',
    options: ['独自', '和伴侣', '和朋友', '一家人'],
    icons: ['🧍', '💑', '👯', '🏡']
  },
  {
    key: 'expect',
    title: '这趟旅行，你最期待什么？',
    options: [
      { label: '酒店躺平', emoji: '🛏️' },
      { label: '当地美食', emoji: '🍜' },
      { label: '历史文化', emoji: '🏛️' },
      { label: '自然风光', emoji: '🌿' }
    ]
  },
  {
    key: 'surprise',
    title: '旅行中遇到什么，会让你惊喜？',
    options: [
      { label: '发现隐藏景点', emoji: '🧭' },
      { label: '认识新朋友', emoji: '🤝' },
      { label: '淘到心动好物', emoji: '🧸' },
      { label: '赶上特色活动', emoji: '🎁' }
    ],
    sub: ['山中瀑布', '无人美术馆', '当地人公园']
  },
  {
    key: 'annoy',
    title: '旅途中，什么最让你扫兴？',
    options: ['规划不清', '景点拥挤', '行程太满', '过度省钱', '起得太早', '路上太久']
  },
  {
    key: 'care',
    title: '旅行中，还有什么需要特别留意？',
    options: [
      { label: '避免剧烈运动', bg: '#F3DFF0', rot: '-4deg' },
      { label: '容易晕车晕船', bg: '#FADCE8', rot: '3deg' },
      { label: '需要无障碍设施', bg: '#D9E4F8', rot: '-2deg' },
      { label: '会带小朋友', bg: '#EAF3C8', rot: '4deg' },
      { label: '会带宠物', bg: '#E3F2D9', rot: '-3deg' },
      { label: '容易高反', bg: '#DCE3EC', rot: '2deg' }
    ]
  }
]

// 问卷顶部进度小图标
const QUIZ_ICONS = ['🏡', '🧳', '🍜', '⛰️', '📸', '🧭', '🎶']

// ---------- 行李清单模板(30件) ----------
const PACKING_TEMPLATE = [
  { group: '个人证件', items: ['身份证', '护照', '签证', '驾照'] },
  { group: '数码产品', items: ['手机', '充电器', '充电宝', '耳机', '相机', '转换插头'] },
  { group: '支付工具', items: ['信用卡', '当地货币现金', '零钱', '手机支付'] },
  { group: '服装鞋袜', items: ['轻便速洗衣物', '睡衣', '一次性内裤', '舒适防滑运动鞋', '防晒外套', '遮阳帽', '拖鞋', '袜子', '雨具'] },
  { group: '洗漱护肤', items: ['牙刷套装', '洗面奶', '防晒霜', '润唇膏'] },
  { group: '医药应急', items: ['感冒药', '创可贴', '晕车药'] }
]

// ---------- 旅行盲盒 ----------
const BLINDBOX = [
  { city: '和田', tag: '玉石之路 · 沙漠玫瑰 · 艾德莱斯', emoji: '🏜️' },
  { city: '喀什', tag: '老城巷陌 · 百年茶馆 · 东门巴扎', emoji: '🕌' },
  { city: '阿勒泰', tag: '白桦林 · 牧道转场 · 人类滑雪起源地', emoji: '⛰️' },
  { city: '平潭', tag: '蓝眼泪 · 石头厝 · 环岛风车田', emoji: '🌊' },
  { city: '景德镇', tag: '陶瓷集市 · 窑火不熄 · 三宝村', emoji: '🏺' },
  { city: '呼伦贝尔', tag: '草原公路 · 白桦牧场 · 星空营地', emoji: '🐎' }
]

module.exports = { QUIZ, QUIZ_ICONS, PACKING_TEMPLATE, BLINDBOX }
