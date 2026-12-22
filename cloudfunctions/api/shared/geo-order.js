// Ephemeral geographic distance, town-cluster fallback, and route-ordering helpers.
// Used strictly in-memory for clustering and ordering during planning/playback;
// heuristic coordinates are never written into saved trips or knowledge snapshots.

const RADIANS = Math.PI / 180

const TOWN_HINTS = [
  // 开平市
  [/大沙/, { lat: 22.548, lng: 112.405 }],
  [/龙胜/, { lat: 22.490, lng: 112.495 }],
  [/马冈/, { lat: 22.445, lng: 112.560 }],
  [/凤仪里/, { lat: 22.392, lng: 112.558 }],
  [/自力村|立园|塘口/, { lat: 22.376, lng: 112.575 }],
  [/赤坎/, { lat: 22.323, lng: 112.608 }],
  [/马降龙|百合/, { lat: 22.295, lng: 112.625 }],
  [/锦江里|瑞石楼|蚬冈/, { lat: 22.265, lng: 112.585 }],
  [/开平南站|三埠|长沙|水口|开平市美术馆|开平市博物馆/, { lat: 22.376, lng: 112.693 }],
  // 蓬江区
  [/长堤|启明里|钓台|白沙|北街/, { lat: 22.584, lng: 113.088 }],
  [/华侨华人博物馆|五邑华侨|汇悦|万达|江门东/, { lat: 22.604, lng: 113.081 }],
  [/杜阮|叱石/, { lat: 22.615, lng: 113.035 }],
  [/潮连/, { lat: 22.638, lng: 113.128 }],
  [/荷塘/, { lat: 22.675, lng: 113.148 }],
  [/良溪|棠下/, { lat: 22.668, lng: 113.065 }],
  // 江海区
  [/白水带|下沙|城央绿廊/, { lat: 22.578, lng: 113.112 }],
  [/陈少白|外海/, { lat: 22.589, lng: 113.148 }],
  [/龙溪湖|江海科技馆|府西/, { lat: 22.565, lng: 113.125 }],
  [/礼乐/, { lat: 22.548, lng: 113.088 }],
  // 新会区
  [/圭峰山|会城|人民会堂|学宫|葵博园/, { lat: 22.536, lng: 113.036 }],
  [/小鸟天堂|江门站/, { lat: 22.503, lng: 113.069 }],
  [/梁启超|茶坑|陈皮村/, { lat: 22.478, lng: 113.047 }],
  [/石板沙|睦洲/, { lat: 22.475, lng: 113.145 }],
  [/双水|小冈/, { lat: 22.448, lng: 112.990 }],
  [/古井/, { lat: 22.421, lng: 113.095 }],
  [/崖门|崖南|古兜/, { lat: 22.170, lng: 113.050 }],
  // 台山市
  [/台城|台山站|台山汽车总站|桂水|石花山/, { lat: 22.256, lng: 112.794 }],
  [/四九|芦荟/, { lat: 22.228, lng: 112.838 }],
  [/水步|草坪/, { lat: 22.338, lng: 112.775 }],
  [/大江|伍炳亮|黄花梨/, { lat: 22.362, lng: 112.825 }],
  [/白沙镇|康桥温泉/, { lat: 22.175, lng: 112.660 }],
  [/斗山|浮月/, { lat: 22.108, lng: 112.845 }],
  [/端芬|梅家大院|海口埠/, { lat: 22.075, lng: 112.758 }],
  [/广海/, { lat: 21.958, lng: 112.795 }],
  [/山咀|川岛|上川|下川/, { lat: 21.848, lng: 112.693 }],
  [/北陡|浪琴湾|那琴/, { lat: 21.865, lng: 112.435 }],
  // 鹤山市
  [/古劳/, { lat: 22.824, lng: 112.953 }],
  [/大雁山|沙坪/, { lat: 22.775, lng: 112.995 }],
  [/龙口/, { lat: 22.735, lng: 112.915 }],
  [/鹤城/, { lat: 22.648, lng: 112.860 }],
  [/双合/, { lat: 22.625, lng: 112.670 }],
  // 恩平市
  [/牛江|冯如/, { lat: 22.371, lng: 112.389 }],
  [/恩城|鳌峰山|恩平市博物馆|恩平站/, { lat: 22.193, lng: 112.315 }],
  [/泉林|航空科技馆|东成/, { lat: 22.255, lng: 112.355 }],
  [/恒大泉都|良西|大田|锦江温泉|山泉湾/, { lat: 22.295, lng: 112.225 }]
]

const DISTRICT_CENTERS = {
  '蓬江区': { lat: 22.592, lng: 113.082 },
  '江海区': { lat: 22.575, lng: 113.120 },
  '新会区': { lat: 22.515, lng: 113.045 },
  '台山市': { lat: 22.252, lng: 112.793 },
  '开平市': { lat: 22.376, lng: 112.693 },
  '鹤山市': { lat: 22.765, lng: 112.965 },
  '恩平市': { lat: 22.193, lng: 112.315 }
}

function validCoord(loc) {
  return Boolean(loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lng) && loc.lat >= 18 && loc.lat <= 26 && loc.lng >= 108 && loc.lng <= 118)
}

function haversineKm(a, b) {
  if (!validCoord(a) || !validCoord(b)) return null
  const dLat = (b.lat - a.lat) * RADIANS
  const dLng = (b.lng - a.lng) * RADIANS
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RADIANS) * Math.cos(b.lat * RADIANS) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x))
}

function approxLocation(point) {
  if (!point) return null
  if (validCoord(point.location)) return { lat: point.location.lat, lng: point.location.lng }
  const text = [
    point.name,
    typeof point.address === 'string' ? point.address : point.address?.text,
    point.summary,
    point.district
  ].filter(Boolean).join(' ')
  for (const [pattern, loc] of TOWN_HINTS) {
    if (pattern.test(text)) return loc
  }
  if (point.district && DISTRICT_CENTERS[point.district]) return DISTRICT_CENTERS[point.district]
  return null
}

function approxOrigin(origin, originLocation) {
  if (validCoord(originLocation)) return { lat: originLocation.lat, lng: originLocation.lng }
  if (!origin) return null
  const text = String(origin)
  for (const [pattern, loc] of TOWN_HINTS) {
    if (pattern.test(text)) return loc
  }
  for (const [district, loc] of Object.entries(DISTRICT_CENTERS)) {
    if (text.includes(district.slice(0, -1))) return loc
  }
  return null
}

// Order a list of points to minimize total path distance (exact DP for <= 10 points, greedy otherwise).
function orderByDistance(items, getLoc, originLoc = null) {
  if (!Array.isArray(items) || items.length < 2) return items || []
  const locs = items.map(getLoc)
  if (locs.filter(Boolean).length < 2) return items
  const n = items.length
  const dist = (a, b) => {
    const d = haversineKm(a, b)
    return d == null ? 15 : d
  }
  if (n <= 9) {
    const size = 1 << n
    const dp = Array.from({ length: size }, () => new Float64Array(n).fill(Infinity))
    const prev = Array.from({ length: size }, () => new Int8Array(n).fill(-1))
    for (let i = 0; i < n; i++) {
      dp[1 << i][i] = originLoc ? dist(originLoc, locs[i]) : 0
    }
    for (let mask = 1; mask < size; mask++) {
      for (let u = 0; u < n; u++) {
        if (!(mask & (1 << u))) continue
        const cur = dp[mask][u]
        if (!Number.isFinite(cur)) continue
        for (let v = 0; v < n; v++) {
          if (mask & (1 << v)) continue
          const nextMask = mask | (1 << v)
          const cand = cur + dist(locs[u], locs[v])
          if (cand < dp[nextMask][v]) {
            dp[nextMask][v] = cand
            prev[nextMask][v] = u
          }
        }
      }
    }
    const full = size - 1
    let bestEnd = 0, bestCost = Infinity
    for (let i = 0; i < n; i++) {
      if (dp[full][i] < bestCost) {
        bestCost = dp[full][i]
        bestEnd = i
      }
    }
    const order = []
    let mask = full, cur = bestEnd
    while (cur !== -1) {
      order.push(cur)
      const p = prev[mask][cur]
      mask ^= 1 << cur
      cur = p
    }
    order.reverse()
    return order.map(i => items[i])
  }
  // Nearest-neighbour fallback for larger arrays.
  const remaining = items.map((item, i) => ({ item, loc: locs[i] }))
  const result = []
  let current = originLoc
  while (remaining.length) {
    let bestIdx = 0
    if (current) {
      let bestDist = Infinity
      for (let i = 0; i < remaining.length; i++) {
        const d = dist(current, remaining[i].loc)
        if (d < bestDist) { bestDist = d; bestIdx = i }
      }
    }
    const [picked] = remaining.splice(bestIdx, 1)
    result.push(picked.item)
    current = picked.loc || current
  }
  return result
}

// Choose a geographically cohesive subset of `target` points from `pool`, keeping `required` and `preferred`.
function selectCohesiveStops(pool, target, { required = [], preferredIds = [], originLoc = null } = {}) {
  const chosen = []
  const used = new Set()
  const add = p => {
    if (!p || used.has(p.id)) return
    used.add(p.id)
    chosen.push(p)
  }
  for (const p of required) add(p)
  for (const p of pool) if (preferredIds.includes(p.id) && chosen.length < target) add(p)
  if (!chosen.length && pool.length) {
    if (originLoc) {
      const nearest = pool.slice().sort((a, b) => {
        const da = haversineKm(originLoc, approxLocation(a)) ?? 999
        const db = haversineKm(originLoc, approxLocation(b)) ?? 999
        return da - db
      })[0]
      add(nearest)
    } else {
      add(pool[0])
    }
  }
  while (chosen.length < target) {
    const remaining = pool.filter(p => !used.has(p.id))
    if (!remaining.length) break
    const anchors = chosen.map(approxLocation).filter(Boolean)
    const next = remaining.slice().sort((a, b) => {
      const la = approxLocation(a), lb = approxLocation(b)
      const da = anchors.length && la ? Math.min(...anchors.map(x => haversineKm(x, la) ?? 99)) : 99
      const db = anchors.length && lb ? Math.min(...anchors.map(x => haversineKm(x, lb) ?? 99)) : 99
      // Strongly prefer stops within the same cluster (< 15 km), breaking ties by original rank.
      const bucketA = da <= 12 ? 0 : da <= 22 ? 1 : 2
      const bucketB = db <= 12 ? 0 : db <= 22 ? 1 : 2
      return bucketA - bucketB || (da - db)
    })[0]
    add(next)
  }
  return orderByDistance(chosen, approxLocation, originLoc)
}

module.exports = {
  validCoord,
  haversineKm,
  approxLocation,
  approxOrigin,
  orderByDistance,
  selectCohesiveStops
}
