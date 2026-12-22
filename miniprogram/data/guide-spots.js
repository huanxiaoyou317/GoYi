const { SPOTS } = require('./spot-data.js')

// 赤坎图文卡使用知识库已核实的条目，供景点导览页使用。
const chikan = {
  id: 'chikan',
  name: '赤坎华侨古镇',
  district: '开平市',
  topic: 1,
  art: 'topic-1',
  summary: '沿潭江分布的侨乡骑楼古镇，国家4A级旅游景区。',
  works: [
    {
      title: '一代宗师',
      type: '电影',
      filmingNote: '叶问家、金楼、白玫瑰理发厅等场景在赤坎拍摄。',
      sources: [
        {
          label: '江门市文旅局：赤坎古镇与电影取景',
          url: 'https://www.jiangmen.gov.cn/bmpd/jmswhgdlytyj/zwgk/gzdt/content/post_3589517.html',
          status: 'verified'
        },
        {
          label: '赤坎镇政府：古镇出行指南',
          url: 'https://www.kaiping.gov.cn/jmkpsckz/gkmlpt/content/3/3291/post_3291523.html',
          status: 'verified'
        }
      ]
    }
  ],
  address: '开平市赤坎镇古镇大道18号',
  narration: {
    label: '粤语 · AI 合成',
    durationSeconds: 49,
    transcript: "而家你嚟到开平赤坎华侨古镇。沿住潭江望过去，一排排骑楼跟住江岸伸展开去。行到骑楼底，不妨抬头睇吓拱窗，再望吓一间接一间嘅铺面，感受下侨乡老街嘅风貌。\n\n如果你睇过《一代宗师》，可能仲记得叶问屋企、金楼同白玫瑰理发厅。呢几个场景，都喺赤坎拍摄。下次重睇套戏，不妨留意镜头入面嘅街景同建筑，再同今日眼前嘅赤坎对照下。"
  },
  arrivalHints: [
    { label: '一日游', destination: '赤坎华侨古镇南门停车场' },
    { label: '住景区酒店', destination: '赤坎华侨古镇北门停车场' }
  ],
  visitNote: '入口、开放、预约及票务以当日公告为准。'
}

module.exports = { GUIDE_SPOTS: [...SPOTS, chikan] }
