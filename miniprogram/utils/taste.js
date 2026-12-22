// 偏好问卷的「口味」结论(问卷结果页与旅行助手共用)
function tasteTitle(expect) {
  const keys = Object.keys(expect || {})
  const has = (k) => keys.indexOf(k) > -1
  if (has('自然风光') && has('历史文化')) return '自然与文化间的轻漫游'
  if (has('自然风光')) return '向山而行的自然派'
  if (has('历史文化')) return '慢游时光的人文派'
  if (has('当地美食')) return '边吃边逛的美食漫游者'
  if (has('酒店躺平')) return '松弛感至上的躺平旅人'
  return '说走就走的自由旅人'
}

module.exports = { tasteTitle }
