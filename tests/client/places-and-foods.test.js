const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const {createApi} = require('../../cloudfunctions/api/core')
const {memory} = require('../backend/memory')

const root = path.resolve(__dirname, '../../miniprogram')
const tap = (dataset = {}) => ({type:'tap', currentTarget:{dataset}})

function createMapStub() {
  const catalog = [
    {id:'poi-heycha-1', name:'喜茶（江门万达店）', address:'蓬江区发展大道万达广场1层', district:'蓬江区', location:{lat:22.6061, lng:113.0782, coordinateSystem:'GCJ-02'}},
    {id:'poi-heycha-2', name:'喜茶（汇悦大融城店）', address:'蓬江区白石大道汇悦大融城1层', district:'蓬江区', location:{lat:22.5985, lng:113.0846, coordinateSystem:'GCJ-02'}},
    {id:'poi-goose-1', name:'古井恒益烧鹅店', address:'新会区古井镇天成街', district:'新会区', location:{lat:22.4215, lng:113.0954, coordinateSystem:'GCJ-02'}},
    {id:'poi-hotel-1', name:'江门保利皇冠假日酒店', address:'蓬江区滨江大道99号', district:'蓬江区', location:{lat:22.6312, lng:113.0918, coordinateSystem:'GCJ-02'}},
    {id:'poi-hotel-2', name:'开平潭江半岛酒店', address:'开平市曙光东路138号', district:'开平市', location:{lat:22.3765, lng:112.6932, coordinateSystem:'GCJ-02'}},
    {id:'poi-spot-cd', name:'长堤历史文化街区东入口', address:'蓬江区长堤风貌街', district:'蓬江区', location:{lat:22.5812, lng:113.0891, coordinateSystem:'GCJ-02'}},
    {id:'poi-spot-rm', name:'新会人民会堂前广场', address:'新会区会城公园路', district:'新会区', location:{lat:22.5244, lng:113.0323, coordinateSystem:'GCJ-02'}}
  ]
  const state = {mode:'ok'}
  return {
    state,
    maps:async (action, args) => {
      if (state.mode === 'rate_limited') throw Object.assign(new Error('rate limited'), {safeCode:'MAP_RATE_LIMITED'})
      if (action === 'place.search') {
        if (state.mode === 'empty') return {items:[]}
        const {keyword, district} = args
        const kw = String(keyword || '').toLowerCase()
        const items = catalog.filter(item =>
          (district === '全国' || district === '江门市' || !district || item.district === district) &&
          (item.name.toLowerCase().includes(kw) || item.address.toLowerCase().includes(kw) || kw.includes('喜茶') && item.id.startsWith('poi-heycha') || kw.includes('皇冠') && item.id === 'poi-hotel-1' || kw.includes('半岛') && item.id === 'poi-hotel-2' || kw.includes('烧鹅') && item.id === 'poi-goose-1' || kw.includes('长堤') && item.id === 'poi-spot-cd' || kw.includes('会堂') && item.id === 'poi-spot-rm')
        )
        return {items}
      }
      if (action === 'route.matrix') {
        const pts = args.points
        const seconds = pts.map(o => pts.map(d => {
          const meters = Math.round((Math.abs(o.lat - d.lat) + Math.abs(o.lng - d.lng)) * 100000)
          return Math.max(60, Math.round(meters / 8))
        }))
        return {seconds}
      }
      if (action === 'route.leg' || action === 'route.drive') {
        const {from, to, waypoints = []} = args
        const seq = [from, ...waypoints, to]
        let totalMeters = 0, totalSeconds = 0
        for (let i = 1; i < seq.length; i++) {
          const m = Math.max(100, Math.round((Math.abs(seq[i].lat - seq[i - 1].lat) + Math.abs(seq[i].lng - seq[i - 1].lng)) * 100000))
          totalMeters += m
          totalSeconds += Math.round(m / 8)
        }
        return {
          distanceMeters:totalMeters,
          durationSeconds:totalSeconds,
          polyline:[from.lat, from.lng, 100, 100],
          tollCents:null
        }
      }
      throw new Error('unexpected map action: ' + action)
    }
  }
}

async function setupHarness(extraDeps = {}) {
  const db = memory()
  const storage = new Map()
  const calls = [], modals = [], sheets = [], navigation = [], toasts = [], clipboards = [], openedLocations = []
  let now = 1796100000000, seq = 0
  const mapStub = createMapStub()
  const api = createApi({
    db,
    appId:'goyi-places-test',
    now:() => (now += 10000),
    maps:mapStub.maps,
    ...extraDeps
  })
  const h = {
    actor:'owner-alice',
    offline:false,
    overrideAction:null,
    mapState:mapStub.state,
    chooseLocationMock:null,
    calls, modals, sheets, navigation, toasts, clipboards, openedLocations
  }
  h.direct = async (action, data = {}, actor = h.actor) => {
    const res = await api({action, data, requestId:'direct-' + (++seq)}, {APPID:'goyi-places-test', OPENID:actor})
    assert.equal(res.ok, true, JSON.stringify(res))
    return res.data
  }
  const wx = {
    getStorageSync:k => storage.has(k) ? structuredClone(storage.get(k)) : '',
    setStorageSync:(k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync:k => storage.delete(k),
    getStorageInfoSync:() => ({keys:[...storage.keys()]}),
    getAccountInfoSync:() => ({miniProgram:{envVersion:'develop'}}),
    getWindowInfo:() => ({windowHeight:760}),
    showModal:o => modals.push(o),
    showActionSheet:o => sheets.push(o),
    showToast:o => toasts.push(o.title),
    setClipboardData:o => { clipboards.push(o.data); if (o.success) o.success() },
    openLocation:o => openedLocations.push(o),
    chooseLocation:o => { if (h.chooseLocationMock) h.chooseLocationMock(o); else if (o.fail) o.fail({errMsg:'chooseLocation:fail not authorized'}) },
    setNavigationBarTitle(){},
    hideShareMenu(){},
    showLoading(){},
    hideLoading(){},
    nextTick:fn => fn(),
    switchTab:o => navigation.push(o.url),
    navigateTo:o => navigation.push(o.url),
    cloud:{
      callFunction:async ({data}) => {
        calls.push(structuredClone(data))
        if (h.offline) throw new Error('network offline')
        if (h.overrideAction) {
          const intercepted = await h.overrideAction(data)
          if (intercepted !== undefined) return {result:intercepted}
        }
        const result = await api(data, {APPID:'goyi-places-test', OPENID:h.actor})
        return {result}
      }
    }
  }
  global.wx = wx
  for (const file of Object.keys(require.cache)) {
    if (file.startsWith(path.join(root, 'services') + path.sep) || file.startsWith(path.join(root, 'config') + path.sep)) {
      delete require.cache[file]
    }
  }
  for (const name of ['request', 'user', 'trips', 'chat', 'cache']) {
    h[name] = require(path.join(root, 'services', name))
  }
  h.features = require(path.join(root, 'config/features'))
  await h.user.me()

  h.createTrip = (days, startDate = '2026-12-05', name = '江门两日游') => h.trips.create({
    name,
    city:'江门',
    startDate,
    routeSchema:2,
    days
  }, 'create-' + (++seq))

  h.page = file => {
    const filename = path.join(root, 'pages', file)
    let definition
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      Page:p => { definition = p },
      wx,
      Date,
      console,
      require:name => require(path.resolve(path.dirname(filename), name))
    })
    return Object.assign({}, definition, {
      data:structuredClone(definition.data),
      setData(patch) {
        for (const [key, val] of Object.entries(patch)) {
          const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.')
          let cur = this.data
          for (const part of parts.slice(0, -1)) cur = cur[part]
          cur[parts.at(-1)] = val
        }
      }
    })
  }
  return h
}

test('meal selection places restaurants around visits and persists each period', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{items:['上午','下午','晚上'].map(period => ({name:period,period}))}])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()
  for (const [meal, index] of [['lunch',1], ['dinner',3], ['breakfast',0]]) {
    p.openPlaceEditor(tap({di:0,kind:'restaurant'}))
    p.placeTextInput({currentTarget:{dataset:{field:'name'}},detail:{value:'喜茶'}})
    await p.searchPlaceCandidates()
    p.confirmPlaceCandidate(tap({index:0}))
    const value = p.data.placeEditor.mealOptions.findIndex(option => option.value === meal)
    p.placePickerChange({currentTarget:{dataset:{field:'mealIndex'}},detail:{value}})
    assert.equal(p.data.placeEditor.insertIndex,index)
    p.applyPlaceEditor()
  }
  await p.save()
  await p.load()
  const items = p.data.viewDays[0].orderedItems
  assert.deepEqual(Array.from(items,item => item.mealLabel || item.name),['早餐','上午','午餐','下午','晚餐','晚上'])
  assert.deepEqual(Array.from(items,item => item.period),['上午','上午','中午','下午','晚上','晚上'])
  p.edit()
  p.editPlaceItem(tap({di:0,si:2}))
  p.placePickerChange({currentTarget:{dataset:{field:'mealIndex'}},detail:{value:3}})
  assert.equal(p.data.placeEditor.insertIndex,4)
  p.placePickerChange({currentTarget:{dataset:{field:'insertIndex'}},detail:{value:1}})
  p.placePickerChange({currentTarget:{dataset:{field:'mealIndex'}},detail:{value:4}})
  assert.equal(p.data.placeEditor.insertIndex,1)
  p.applyPlaceEditor()
  assert.equal(p.data.form.days[0].items[1].meal,'other')
})

test('1. dining order stays faithful before, between, and after spots without period-regrouping distortion', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{
    items:[
      {name:'长堤历史文化街区', spotId:'changdi', period:'上午', durationMinutes:90, note:''},
      {name:'新会人民会堂', spotId:'renminhuitang', period:'下午', durationMinutes:60, note:''}
    ]
  }, {items:[]}])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // 1) Add pre-visit restaurant BEFORE spot 1 (even if meal is lunch, exact array order must win!)
  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  assert.equal(p.data.placeEditor.candidates.length, 2)
  assert.equal(p.data.placeEditor.confirmedPlace, null, 'must never auto-pick first candidate')
  p.confirmPlaceCandidate(tap({index:1}))
  assert.equal(p.data.placeEditor.name, '喜茶（汇悦大融城店）')
  p.placePickerChange({currentTarget:{dataset:{field:'mealIndex'}}, detail:{value:2}}) // lunch
  p.placeTextInput({currentTarget:{dataset:{field:'plannedArrival'}}, detail:{value:'11:30'}})
  p.placePickerChange({currentTarget:{dataset:{field:'insertIndex'}}, detail:{value:0}}) // before spot 1
  p.applyPlaceEditor()

  // 2) Add dinner AFTER spots
  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'古井烧鹅'}})
  p.placePickerChange({currentTarget:{dataset:{field:'districtIndex'}}, detail:{value:3}}) // 新会区
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.placePickerChange({currentTarget:{dataset:{field:'mealIndex'}}, detail:{value:3}}) // dinner
  p.placePickerChange({currentTarget:{dataset:{field:'period'}}, detail:{value:2}}) // 晚上
  p.placePickerChange({currentTarget:{dataset:{field:'insertIndex'}}, detail:{value:3}}) // at end
  p.applyPlaceEditor()

  await p.save()
  await p.load()

  const ordered = p.data.viewDays[0].orderedItems
  assert.deepEqual([...ordered.map(x => x.name)], [
    '喜茶（汇悦大融城店）',
    '长堤历史文化街区',
    '新会人民会堂',
    '古井恒益烧鹅店'
  ])
  // Verify groups also preserve exact sequence even when lunch precedes 上午!
  const groupFlat = [...p.data.viewDays[0].groups.flatMap(g => g.items.map(x => x.name))]
  assert.deepEqual(groupFlat, [
    '喜茶（汇悦大融城店）',
    '长堤历史文化街区',
    '新会人民会堂',
    '古井恒益烧鹅店'
  ])
  assert.equal(ordered[0].hasSchedule, false, 'user restaurant must never claim scenic opening verification')
  assert.equal(ordered[0].mealLabel, '午餐')
  assert.match(ordered[0].plannedArrivalText, /11:30.*仅个人记录/)

  // Reorder restaurant between the two spots via reinsertSpot and move to Day 2 via moveDay
  p.edit()
  p.reinsertSpot({currentTarget:{dataset:{di:0, si:0}}, detail:{value:1}})
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], [
    '长堤历史文化街区',
    '喜茶（汇悦大融城店）',
    '新会人民会堂',
    '古井恒益烧鹅店'
  ])
  p.moveDay({currentTarget:{dataset:{di:0, si:3}}, detail:{value:1}})
  await p.save()
  assert.equal(p.data.trip.days[1].items[0].name, '古井恒益烧鹅店')
  assert.equal(p.data.trip.days[1].items[0].meal, 'dinner')
  assert.equal(p.data.trip.days[1].items[0].place.address, '新会区古井镇天成街')
})

test('2. place input guards, re-confirmation on edit, empty/error resilience, and chooseLocation gate', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{items:[{name:'长堤', spotId:'changdi', period:'上午', durationMinutes:60, note:''}]}])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  const searchCountBefore = h.calls.filter(c => c.action === 'place.search').length

  // Reject pasted share URL
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'https://v.douyin.com/abc123'}})
  await p.searchPlaceCandidates()
  assert.match(p.data.placeEditor.error, /分享链接/)

  // Reject pasted raw lat/lng
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'22.5812, 113.0891'}})
  await p.searchPlaceCandidates()
  assert.match(p.data.placeEditor.error, /经纬度/)

  // Reject >96 UTF-8 bytes (~33+ Chinese chars)
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'江门五邑侨乡特色私房菜餐厅超长测试门店名称关键词'.repeat(2)}})
  await p.searchPlaceCandidates()
  assert.match(p.data.placeEditor.error, /搜索词过长/)
  assert.equal(h.calls.filter(c => c.action === 'place.search').length, searchCountBefore, 'invalid inputs never hit cloud place.search')

  // Empty search & rate-limited search preserve draft
  h.mapState.mode = 'empty'
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'不存在的小店'}})
  await p.searchPlaceCandidates()
  assert.match(p.data.placeEditor.error, /未找到匹配地点/)
  assert.equal(p.data.placeEditor.name, '不存在的小店')

  h.mapState.mode = 'rate_limited'
  await p.searchPlaceCandidates()
  assert.match(p.data.placeEditor.error, /额度|受限|稍后/)
  h.mapState.mode = 'ok'

  // Confirm candidate, then edit address -> must invalidate confirmedPlace and block apply!
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  assert.ok(p.data.placeEditor.confirmedPlace)
  p.placeTextInput({currentTarget:{dataset:{field:'addressInput'}}, detail:{value:'改去别的商场分店'}})
  assert.equal(p.data.placeEditor.confirmedPlace, null)
  p.applyPlaceEditor()
  assert.match(p.data.placeEditor.error, /确认具体地点/)
  assert.equal(p.data.form.days[0].items.length, 1, 'unconfirmed edit never enters draft')

  // Default chooseLocation feature gate is off
  assert.equal(p.data.features.chooseLocation, false)
  p.chooseManualLocation()
  assert.match(p.data.placeEditor.error, /未申请定位选点权限/)

  // When enabled in controlled environment: cancel writes nothing, out-of-range rejected, valid GCJ-02 accepted without providerPoiId
  p.data.features = {...p.data.features, chooseLocation:true}
  h.chooseLocationMock = o => o.fail({errMsg:'chooseLocation:fail cancel'})
  p.setData({'placeEditor.error':''})
  p.chooseManualLocation()
  assert.equal(p.data.placeEditor.error, '')
  assert.equal(p.data.placeEditor.confirmedPlace, null)

  h.chooseLocationMock = o => o.success({name:'无效坐标', address:'合成地址', latitude:91, longitude:121.49})
  p.chooseManualLocation()
  assert.match(p.data.placeEditor.error, /坐标无效/)

  h.chooseLocationMock = o => o.success({name:'江边老牌茶楼', address:'蓬江区堤中路18号', latitude:22.582, longitude:113.088})
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:''}})
  p.chooseManualLocation()
  assert.equal(p.data.placeEditor.confirmedPlace.source, 'user-confirmed')
  assert.equal('providerPoiId' in p.data.placeEditor.confirmedPlace, false)
})

test('3. hotel origin/rest/destination, same-hotel multi-stop, route.plan locks & >6 mid-day limit', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{
    items:[
      {name:'长堤历史文化街区', spotId:'changdi', period:'上午', durationMinutes:90, note:''},
      {name:'新会人民会堂', spotId:'renminhuitang', period:'下午', durationMinutes:60, note:''}
    ]
  }])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // Set hotel as origin
  p.openPlaceEditor(tap({di:0, kind:'hotel', role:'origin'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.applyPlaceEditor()
  assert.equal(p.data.form.days[0].routeEndpoints.origin.name, '江门保利皇冠假日酒店')

  // Copy origin hotel as mid-day rest stop AND add a second mid-day rest stop of the SAME hotel AND set same hotel as destination
  p.copyEndpointToRest(tap({di:0, role:'origin'}))
  p.copyEndpointToRest(tap({di:0, role:'origin'}))
  p.openPlaceEditor(tap({di:0, kind:'hotel', role:'destination'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.applyPlaceEditor()

  await p.save()
  assert.equal(p.data.viewDays[0].originView.name, '江门保利皇冠假日酒店')
  assert.equal(p.data.viewDays[0].destinationView.name, '江门保利皇冠假日酒店')
  assert.equal(p.data.trip.days[0].items.filter(x => x.kind === 'hotel').length, 2, 'same hotel multiple mid-day rest stops preserved')

  // Open routePreview: origin and destination auto-populated, hotel stops locked (movable: false)
  p.openRoutePreview(tap({day:0}))
  assert.equal(p.data.routePreview.endIndex, 3)
  assert.equal(p.data.routePreview.tooMany, false)
  p.previewMode(tap({mode:'optimize'}))
  // Confirm the 2 scenic spots for route.plan
  p.previewKeyword({currentTarget:{dataset:{index:1}}, detail:{value:'长堤'}})
  await p.previewSearch(tap({index:1}))
  p.choosePreviewPoint(tap({index:0}))
  p.previewKeyword({currentTarget:{dataset:{index:2}}, detail:{value:'会堂'}})
  await p.previewSearch(tap({index:2}))
  p.choosePreviewPoint(tap({index:0}))

  // Attempt to toggle movable on hotel stop (index 3) -> must stay false! Scenic stop (index 1) -> becomes true
  p.previewMovable({currentTarget:{dataset:{index:3}}, detail:{value:true}})
  p.previewMovable({currentTarget:{dataset:{index:1}}, detail:{value:true}})
  assert.equal(p.data.routePreview.rows[3].movable, false)
  assert.equal(p.data.routePreview.rows[1].movable, true)

  await p.queryRoutePreview()
  const planCall = h.calls.filter(c => c.action === 'route.plan').at(-1).data
  assert.equal('kind' in planCall.origin, false, 'origin must not carry kind')
  assert.equal('kind' in planCall.end.point, false, 'destination point must not carry kind')
  assert.equal(new Set(planCall.stops.map(s => s.id)).size, planCall.stops.length, 'each occurrence has unique stop ID')
  assert.equal(planCall.stops[2].kind, 'hotel')
  assert.equal(planCall.stops[2].movable, false)
  // Consecutive identical-coordinate hotel stops produce sameLocation: true leg
  assert.ok(p.data.routePreview.result.legs.some(l => l.sameLocation === true))

  // Convert destination hotel into mid-day stop via editEndpoint -> removes destination endpoint
  p.edit()
  p.editEndpoint(tap({di:0, role:'destination'}))
  p.placeHotelRole(tap({role:'insert'}))
  p.applyPlaceEditor()
  assert.equal(p.data.form.days[0].routeEndpoints.destination, undefined)
  assert.equal(p.data.form.days[0].items.length, 5)

  // Verify 6 stops + origin is allowed, while 7 mid-day stops triggers >6 limit
  p.copyEndpointToRest(tap({di:0, role:'origin'}))
  await p.save()
  assert.equal(p.data.trip.days[0].items.length, 6)
  p.openRoutePreview(tap({day:0}))
  assert.equal(p.data.routePreview.tooMany, false, '6 mid-day stops + origin do not exceed 6-stop limit')
  p.closeRoutePreview()

  p.edit()
  p.copyEndpointToRest(tap({di:0, role:'origin'}))
  await p.save()
  assert.equal(p.data.trip.days[0].items.length, 7)
  p.openRoutePreview(tap({day:0}))
  assert.equal(p.data.routePreview.tooMany, true)
  assert.match(p.data.routePreview.error, /最多规划 6 个中途地点/)
})

test('4. cross-day hotel copies to next-day origin with overwrite confirmation, last-day guard, atomic save & conflict safety', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([
    {items:[{name:'长堤', spotId:'changdi', period:'上午', durationMinutes:60, note:''}]},
    {items:[{name:'自力村碉楼群', spotId:'zilicun', period:'上午', durationMinutes:120, note:''}]}
  ])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // Last day (di = 1) must NOT allow copyToNextDayOrigin
  p.openPlaceEditor(tap({di:1, kind:'hotel', role:'destination'}))
  assert.equal(p.data.placeEditor.canCopyNextDay, false)
  p.toggleCopyNextDay({detail:{value:true}})
  assert.equal(p.data.placeEditor.copyToNextDayOrigin, false)
  p.closePlaceEditor()

  // Day 1 (di = 0) destination hotel with copyToNextDayOrigin = true
  p.openPlaceEditor(tap({di:0, kind:'hotel', role:'destination'}))
  assert.equal(p.data.placeEditor.canCopyNextDay, true)
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.toggleCopyNextDay({detail:{value:true}})
  p.applyPlaceEditor()

  // Cancel modal -> nothing written yet
  assert.match(h.modals.at(-1).content, /第 2 天的出发起点/)
  h.modals.at(-1).success({confirm:false})
  assert.equal(p.data.form.days[0].routeEndpoints, undefined)

  // Confirm modal -> writes Day 1 destination + Day 2 origin into draft, single trip.update saves both
  p.applyPlaceEditor()
  h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.form.days[0].routeEndpoints.destination.name, '江门保利皇冠假日酒店')
  assert.equal(p.data.form.days[1].routeEndpoints.origin.name, '江门保利皇冠假日酒店')

  const updatesBefore = h.calls.filter(c => c.action === 'trip.update').length
  await p.save()
  assert.equal(h.calls.filter(c => c.action === 'trip.update').length, updatesBefore + 1, 'both days saved in single trip.update')
  assert.equal(p.data.trip.days[1].routeEndpoints.origin.name, '江门保利皇冠假日酒店')

  // Overwriting existing Day 2 origin mentions old hotel name; independent Day 2 change does not touch Day 1
  p.openPlaceEditor(tap({di:0, kind:'hotel', role:'destination'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'潭江半岛'}})
  p.placePickerChange({currentTarget:{dataset:{field:'districtIndex'}}, detail:{value:5}}) // 开平市
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.toggleCopyNextDay({detail:{value:true}})
  p.applyPlaceEditor()
  assert.match(h.modals.at(-1).content, /江门保利皇冠假日酒店/)
  h.modals.at(-1).success({confirm:true})

  // Trigger version conflict before saving -> unsaved cross-day draft is preserved!
  await h.direct('trip.update', {
    id:trip.id,
    expectedVersion:p.data.trip.version,
    route:{...h.trips.routeOf(p.data.trip), note:'并发修改'}
  })
  await p.save()
  assert.equal(p.data.conflict, true)
  assert.equal(p.data.editing, true)
  assert.equal(p.data.form.days[1].routeEndpoints.origin.name, '开平潭江半岛酒店')
})

test('5. trip.suggestPlacement covers meal/hotel habits, handles TRIP_LOCATION_LIMIT null-safely, and never locks manual edits', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{
    items:[
      {name:'长堤历史文化街区', spotId:'changdi', period:'上午', durationMinutes:90, note:''},
      {name:'新会人民会堂', spotId:'renminhuitang', period:'下午', durationMinutes:60, note:''}
    ]
  }, {items:[]}])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))

  // before-visits -> index 0
  p.placeHabitSelect(tap({group:'meal', value:'before-visits'}))
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:0})
  assert.equal(p.data.placeEditor.suggestion.distanceCompared, false)

  // between-visits -> index 1
  p.placeHabitSelect(tap({group:'meal', value:'between-visits'}))
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:1})

  // after-visits -> index 2
  p.placeHabitSelect(tap({group:'meal', value:'after-visits'}))
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:2})

  // Apply suggestion -> writes to draft only (not saved yet), and user can still moveSpot freely!
  const verBefore = p.data.trip.version
  p.applyPlaceEditor()
  assert.equal(p.data.trip.version, verBefore, 'applying suggestion must not auto-save to cloud')
  assert.equal(p.data.form.days[0].items[2].name, '喜茶（江门万达店）')
  p.moveSpot(tap({di:0, si:2, step:-2}))
  assert.equal(p.data.form.days[0].items[0].name, '喜茶（江门万达店）', 'suggested item remains freely movable')
  await p.save()

  // Hotel habits: origin, rest, destination (after saving updated draft)
  p.openPlaceEditor(tap({di:0, kind:'hotel'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))

  for (const [habit, expectedType] of [['origin', 'origin'], ['rest', 'insert'], ['destination', 'destination']]) {
    p.placeHabitSelect(tap({group:'hotel', value:habit}))
    await p.requestPlacementSuggestion()
    assert.equal(p.data.placeEditor.selectedTarget.type, expectedType)
  }

  // Simulate TRIP_LOCATION_LIMIT unavailable response -> null-safe friendly error
  h.overrideAction = async data => {
    if (data.action === 'trip.suggestPlacement') {
      return {ok:true, data:{status:'unavailable', reason:'TRIP_LOCATION_LIMIT', tripVersion:data.data.expectedVersion, basedOn:'draft', draftRevision:data.data.draftRevision, recommended:null, alternatives:[], warnings:[]}}
    }
  }
  await p.requestPlacementSuggestion()
  assert.equal(p.data.placeEditor.suggestion, null)
  assert.match(p.data.placeEditor.error, /100 个上限/)
  h.overrideAction = null
})

test('6. history preview & restore across 3+ edits preserve addresses, endpoints, localFoodIds, and highlight address-only diffs', async () => {
  const h = await setupHarness()
  const foodSearch = await h.direct('knowledge.search', {cat:'food', limit:5})
  const foodId = foodSearch.items[0].id

  // Version 1
  const v1 = await h.createTrip([{
    items:[{name:'长堤', spotId:'changdi', period:'上午', durationMinutes:60, note:''}]
  }])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:v1.id})
  await p.load()

  // Edit 1 -> Version 2: add restaurant (branch 1) + hotel destination + localFoodId
  p.edit()
  p.data.form.days[0].localFoodIds = [foodId]
  p.data.form.days[0].routeEndpoints = {
    destination:{name:'江门保利皇冠假日酒店', kind:'hotel', place:{address:'蓬江区滨江大道99号', location:{lat:22.6312, lng:113.0918, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-hotel-1'}}
  }
  p.data.form.days[0].items.push({
    name:'喜茶', spotId:'', kind:'restaurant', meal:'lunch', plannedArrival:'12:30', period:'下午', durationMinutes:45, note:'',
    place:{address:'蓬江区发展大道万达广场1层', location:{lat:22.6061, lng:113.0782, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-heycha-1'}
  })
  await p.save()
  assert.equal(p.data.trip.version, 2)

  // Edit 2 -> Version 3: change ONLY the restaurant's address & coordinates (keep same name '喜茶'!)
  p.edit()
  p.data.form.days[0].items[1].place = {
    address:'蓬江区白石大道汇悦大融城1层',
    location:{lat:22.5985, lng:113.0846, coordinateSystem:'GCJ-02'},
    source:'user-confirmed',
    providerPoiId:'poi-heycha-2'
  }
  await p.save()
  assert.equal(p.data.trip.version, 3)

  // Edit 3 -> Version 4: add origin hotel
  p.edit()
  p.data.form.days[0].routeEndpoints.origin = {
    name:'开平潭江半岛酒店', kind:'hotel',
    place:{address:'开平市曙光东路138号', location:{lat:22.3765, lng:112.6932, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-hotel-2'}
  }
  await p.save()
  assert.equal(p.data.trip.version, 4)

  // Preview Version 2 vs Current Version 4 -> address/coordinate diff on '喜茶' AND origin diff must be marked!
  await p.openHistory()
  assert.equal(p.data.historyItems.length, 3)
  await p.previewVersion(tap({version:2}))
  const beforeDay = p.data.historyPreview.beforeView.days[0]
  const afterDay = p.data.historyPreview.afterView.days[0]
  assert.equal(beforeDay.originView.diff, 'removed')
  assert.equal(beforeDay.items[1].diff, 'removed', 'address-only change on same-name restaurant is highlighted in diff')
  assert.equal(afterDay.items[1].diff, 'added')
  assert.equal(afterDay.items[1].addressText, '蓬江区发展大道万达广场1层')

  // Restore Version 2 -> produces Version 5 preserving Version 2's branch address, destination hotel, and localFoodIds!
  p.confirmRestore()
  await h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.trip.version, 5)
  assert.equal(p.data.trip.days[0].items[1].place.address, '蓬江区发展大道万达广场1层')
  assert.equal(p.data.trip.days[0].routeEndpoints.destination.name, '江门保利皇冠假日酒店')
  assert.equal(p.data.trip.days[0].routeEndpoints.origin, undefined)
  assert.deepEqual([...p.data.trip.days[0].localFoodIds], [foodId])
})

test('7. viewer read-only, revoked access, missing food fallback, and CLIENT_UPDATE_REQUIRED / AI_EDIT_CONTAINS_USER_PLACES', async () => {
  const h = await setupHarness({
    model:async () => JSON.stringify({kind:'answer', text:'ok', refs:[]})
  })
  assert.match(h.request.error('CLIENT_UPDATE_REQUIRED').message, /更新小程序/)
  assert.match(h.request.error('AI_EDIT_CONTAINS_USER_PLACES').message, /包含你添加的餐厅或酒店.*原行程已保留/)

  const foodRes = await h.direct('knowledge.search', {district:'新会区', cat:'food', limit:5})
  const validFood = foodRes.items[0]

  const trip = await h.createTrip([{
    localFoodIds:[validFood.id],
    routeEndpoints:{
      destination:{name:'江门保利皇冠假日酒店', kind:'hotel', place:{address:'蓬江区滨江大道99号', location:{lat:22.6312, lng:113.0918, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-hotel-1'}}
    },
    items:[
      {name:'新会陈皮村', spotId:'chencun', period:'上午', durationMinutes:90, note:''},
      {name:'古井恒益烧鹅店', spotId:'', kind:'restaurant', meal:'lunch', period:'下午', durationMinutes:60, note:'订靠窗位',
        place:{address:'新会区古井镇天成街', location:{lat:22.4215, lng:113.0954, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-goose-1'}}
    ]
  }])

  // Selecting a confirmed restaurant for replacement offers a shortcut to the route editor.
  const aiPage = h.page('ai/ai.js')
  h.wx = global.wx
  global.wx.setStorageSync('jm_adjust_trip', trip.id)
  await aiPage.onShow()
  aiPage.chooseEditStop({detail:{value:'2'}})
  aiPage.onInput({detail:{value:'帮我替换这家餐厅'}})
  await aiPage.send()
  assert.match(aiPage.data.operationError, /包含你添加的餐厅或酒店/)
  assert.equal(aiPage.data.retryLabel, '去编辑路线')
  aiPage.retry()
  assert.equal(h.navigation.at(-1), '/pages/cloud-trip/cloud-trip?id=' + trip.id)

  // Invite viewer Bob: sees restaurant/hotel address and local foods, cannot edit, cleared on hide & revoked on removal
  const invite = await h.direct('invite.create', {tripId:trip.id})
  await h.direct('invite.accept', {token:invite.token}, 'viewer-bob')
  h.actor = 'viewer-bob'
  await h.user.me(true)

  const viewerPage = h.page('cloud-trip/cloud-trip.js')
  viewerPage.onLoad({id:trip.id})
  await viewerPage.load()
  assert.equal(viewerPage.data.trip.role, 'viewer')
  assert.equal(viewerPage.data.viewDays[0].orderedItems[1].addressText, '新会区古井镇天成街')
  assert.equal(viewerPage.data.viewDays[0].destinationView.name, '江门保利皇冠假日酒店')
  assert.equal(viewerPage.data.viewDays[0].localFoods[0].name, validFood.name)
  viewerPage.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  viewerPage.openFoodPicker(tap({di:0}))
  assert.equal(viewerPage.data.editing, false)
  assert.equal(viewerPage.data.placeEditor, null)
  viewerPage.onHide()
  assert.equal(viewerPage.data.trip, null, 'viewer trip cleared on hide')

  const memberList = await h.direct('member.list', {tripId:trip.id}, 'owner-alice')
  const viewerMember = memberList.members.find(m => m.role === 'viewer')
  await h.direct('member.remove', {tripId:trip.id, userId:viewerMember.userId, expectedVersion:viewerMember.version}, 'owner-alice')
  viewerPage.hidden = false
  await viewerPage.load()
  assert.equal(viewerPage.data.trip, null)
  assert.ok(viewerPage.data.error)

  // Owner missing-food fallback: simulate knowledge update where validFood.id is returned in missing[]
  h.actor = 'owner-alice'
  await h.user.me(true)
  h.overrideAction = async data => {
    if (data.action === 'knowledge.get') {
      return {ok:true, data:{items:[], missing:data.data.ids, knowledgeVersion:'v-new', contentHash:'a'.repeat(64)}}
    }
  }
  const ownerPage = h.page('cloud-trip/cloud-trip.js')
  ownerPage.onLoad({id:trip.id})
  await ownerPage.load()
  await new Promise(r => setImmediate(r))
  assert.equal(ownerPage.data.viewDays[0].localFoods[0].missing, true)
  assert.equal(ownerPage.data.viewDays[0].localFoods[0].name, '资料已更新')
  ownerPage.removeDayFood(tap({di:0, id:validFood.id}))
  assert.equal(ownerPage.data.editing, true)
  assert.equal(ownerPage.data.form.days[0].localFoodIds, undefined)
  h.overrideAction = null
  await ownerPage.save()
  assert.equal(ownerPage.data.trip.days[0].localFoodIds, undefined)
})

test('8. regional food picker in cloud-trip & skippable food option in AI planning', async () => {
  const h = await setupHarness({
    model:require('./agent-plan-model')([[{id:'chencun',period:'上午'},{id:'renminhuitang',period:'下午'}]])
  })

  // Part A: cloud-trip regional food picker, copy keyword, and jump to restaurant search
  const trip = await h.createTrip([{
    items:[{name:'新会陈皮村', spotId:'chencun', period:'上午', durationMinutes:90, note:''}]
  }])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  await p.openFoodPicker(tap({di:0}))
  assert.equal(p.data.foodPicker.loading, false)
  assert.ok(p.data.foodPicker.groups.length >= 1)
  assert.equal(p.data.foodPicker.groups[0].district, '新会区')
  const pickedFood = p.data.foodPicker.groups[0].items[0]
  p.toggleFoodOption(tap({id:pickedFood.id}))
  assert.deepEqual([...p.data.form.days[0].localFoodIds], [pickedFood.id])
  p.closeFoodPicker()
  await p.save()

  assert.equal(p.data.viewDays[0].localFoods[0].id, pickedFood.id)
  p.copyFoodKeyword(tap({name:pickedFood.name, district:pickedFood.district}))
  assert.equal(h.clipboards.at(-1), pickedFood.district + ' ' + pickedFood.name)
  p.addRestaurantFromFood(tap({di:0, name:pickedFood.name, district:pickedFood.district}))
  assert.equal(p.data.placeEditor.kind, 'restaurant')
  assert.equal(p.data.placeEditor.addressInput, pickedFood.name)

  // Part B: AI planning with optional food selection vs skipped food selection
  const ai = h.page('ai/ai.js')
  ai.onLoad()
  ai.closeNotice()
  await ai.onShow()

  ai.onInput({detail:{value:'帮我规划新会自驾1日游，2026-12-10出发'}})
  await ai.send()
  if (ai.data.plan && ai.data.plan.status === 'clarify') {
    ai.pickSpan(tap({v:1}))
    ai.pickTransport(tap({v:'drive'}))
    ai.pickPlanDate({detail:{value:'2026-12-10'}})
    await ai.submitClarify()
  }
  assert.equal(ai.data.plan.status, 'ready')

  // Opt-in to regional food recommendations before confirmPlan
  ai.toggleWantFood()
  assert.equal(ai.data.wantFoodRecommend, true)
  await ai.confirmPlan()
  // Wait for async loadDraftFoods
  await new Promise(r => setTimeout(r, 20))
  const draftMsg = ai.data.msgs.findLast(m => m.draft && !m.draft.target)
  assert.ok(draftMsg)
  assert.equal(ai.data.draftFoods[draftMsg.id].open, true)
  const dayFoods = ai.data.draftFoods[draftMsg.id].days[0].items
  assert.ok(dayFoods.length >= 1)

  // User skips food recommendation -> 0 trip.update calls; re-opening and selecting a food persists localFoodIds on save!
  ai.skipDraftFoods(tap({id:draftMsg.id}))
  assert.equal(ai.data.draftFoods[draftMsg.id].open, false)
  assert.equal(ai.data.selectedDraftFoods[draftMsg.id], undefined)

  // Real cloud AI draft save with checked food item
  ai.onInput({detail:{value:'帮我规划新会区自驾1天游，2026-12-12出发'}})
  await ai.send()
  if (ai.data.plan && ai.data.plan.status === 'clarify') {
    ai.pickSpan(tap({v:1}))
    ai.pickTransport(tap({v:'drive'}))
    ai.pickPlanDate({detail:{value:'2026-12-12'}})
    await ai.submitClarify()
  }
  if(!ai.data.wantFoodRecommend)ai.toggleWantFood()
  await ai.confirmPlan()
  await new Promise(r => setTimeout(r, 20))
  const cloudDraftMsg = ai.data.msgs.findLast(m => m.draft && !m.draft.target)
  const foodChoice = ai.data.draftFoods[cloudDraftMsg.id].days[0].items[0]
  ai.toggleDraftFood(tap({id:cloudDraftMsg.id, di:0, fid:foodChoice.id}))
  ai.saveDraft(tap({id:cloudDraftMsg.id}))
  h.modals.at(-1).success({confirm:true})
  await new Promise(r => setTimeout(r, 30))
  const savedMsg = ai.data.msgs.find(m => m.id === cloudDraftMsg.id)
  assert.ok(savedMsg.savedTripId)
  const savedTrip = await h.direct('trip.get', {id:savedMsg.savedTripId})
  assert.deepEqual([...savedTrip.days[0].localFoodIds], [foodChoice.id])
})

test('9. [P1 regression] stale place editor after reorder, remove, moveDay, or endpoint change never overwrites neighbor stops', async () => {
  const h = await setupHarness()
  const restPlace = {address:'蓬江区白石大道汇悦大融城1层', location:{lat:22.5985, lng:113.0846, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-heycha-2'}
  const hotelPlace = {address:'蓬江区滨江大道99号', location:{lat:22.6312, lng:113.0918, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-hotel-1'}
  const trip = await h.createTrip([
    {
      routeEndpoints:{destination:{name:'江门保利皇冠假日酒店', kind:'hotel', place:hotelPlace}},
      items:[
        {name:'餐厅A', spotId:'', kind:'restaurant', meal:'lunch', period:'上午', durationMinutes:60, note:'', place:restPlace},
        {name:'长堤历史文化街区', spotId:'changdi', period:'下午', durationMinutes:90, note:''}
      ]
    },
    {items:[]}
  ])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // Scenario A: open editor for 餐厅A (si=0), move 餐厅A down to si=1, then click apply -> must NOT overwrite 长堤!
  p.edit()
  p.editPlaceItem(tap({di:0, si:0}))
  p.moveSpot(tap({di:0, si:0, step:1}))
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], ['长堤历史文化街区', '餐厅A'])
  assert.equal(p.data.placeEditor.targetStale, true)
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], ['长堤历史文化街区', '餐厅A'])
  assert.match(p.data.placeEditor.error, /已失效/)

  // Scenario B: open editor for 餐厅A (si=1), moveDay to day 2 -> stale editor must not overwrite anything
  p.editPlaceItem(tap({di:0, si:1}))
  p.moveDay({currentTarget:{dataset:{di:0, si:1}}, detail:{value:1}})
  assert.equal(p.data.placeEditor.targetStale, true)
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], ['长堤历史文化街区'])
  assert.deepEqual([...p.data.form.days[1].items.map(x => x.name)], ['餐厅A'])

  // Scenario C: open endpoint editor for hotel, removeEndpoint while editor open -> stale editor must not re-insert or lose spot
  p.editEndpoint(tap({di:0, role:'destination'}))
  p.placeHotelRole(tap({role:'insert'}))
  p.removeEndpoint(tap({di:0, role:'destination'}))
  assert.equal(p.data.placeEditor.targetStale, true)
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], ['长堤历史文化街区'])
})

test('10. [P2 regression] draft-based suggestPlacement handles unsaved [A,B,C], editing existing items, CONFLICT, and in-flight invalidation', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{
    items:[
      {name:'长堤历史文化街区', spotId:'changdi', period:'上午', durationMinutes:90, note:''},
      {name:'新会人民会堂', spotId:'renminhuitang', period:'下午', durationMinutes:60, note:''}
    ]
  }])

  // Verify backward-compatible 4-arg call still works with basedOn='saved'
  const legacyRes = await h.trips.suggestPlacement(trip.id, 1, {
    name:'喜茶', kind:'restaurant',
    place:{address:'蓬江区', location:{lat:22.6, lng:113.08, coordinateSystem:'GCJ-02'}, source:'user-confirmed'}
  }, {mealPlacement:'after-visits'})
  assert.equal(legacyRes.basedOn, 'saved')
  assert.deepEqual(legacyRes.recommended, {type:'insert', index:2})

  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // Saved [A, B], unsaved draft [A, B, C] -> after-visits MUST return index=3 (after C) without auto-saving!
  p.edit()
  p.addSpot(tap({di:0}))
  h.modals.at(-1).success({confirm:true, content:'景点C'})
  assert.equal(p.data.form.days[0].items.length, 3)

  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))

  // Check before-visits (0), between-visits (1), after-visits (3) on unsaved [A, B, C]
  p.placeHabitSelect(tap({group:'meal', value:'before-visits'}))
  await p.requestPlacementSuggestion()
  assert.equal(p.data.placeEditor.suggestion.basedOn, 'draft')
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:0})

  p.placeHabitSelect(tap({group:'meal', value:'between-visits'}))
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:1})

  p.placeHabitSelect(tap({group:'meal', value:'after-visits'}))
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:3})
  assert.equal(p.data.trip.version, 1, 'must never auto-save draft to obtain suggestion')

  // Apply after-visits suggestion -> [A, B, C, 喜茶]
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], ['长堤历史文化街区', '新会人民会堂', '景点C', '喜茶（江门万达店）'])

  // Editing an existing restaurant when a second same-name stop also exists:
  // remove ONLY the edited occurrence from routeForSuggestion, keeping the other same-name stop intact!
  const dupPlace = {address:'蓬江区发展大道万达广场1层', location:{lat:22.6061, lng:113.0782, coordinateSystem:'GCJ-02'}, source:'user-confirmed', providerPoiId:'poi-heycha-1'}
  p.data.form.days[0].items.splice(0, 0, {name:'喜茶（江门万达店）', spotId:'', kind:'restaurant', period:'上午', durationMinutes:30, note:'第一杯', place:dupPlace})
  p.onDraftStructureChanged()
  // Now draft is [喜茶(0), 长堤(1), 会堂(2), 景点C(3), 喜茶(4)]
  p.editPlaceItem(tap({di:0, si:0}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeHabitSelect(tap({group:'meal', value:'after-visits'}))
  await p.requestPlacementSuggestion()
  const editSuggestPayload = h.calls.filter(c => c.action === 'trip.suggestPlacement').at(-1).data
  assert.equal(editSuggestPayload.route.days[0].items.length, 4, 'only the single edited occurrence is excluded from routeForSuggestion')
  assert.equal(editSuggestPayload.route.days[0].items.filter(x => x.name === '喜茶（江门万达店）').length, 1, 'other same-name stop is preserved')
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:4})
  p.applyPlaceEditor()
  assert.equal(p.data.form.days[0].items.length, 5)
  assert.equal(p.data.form.days[0].items[0].name, '长堤历史文化街区')
  assert.equal(p.data.form.days[0].items[4].note, '第一杯')

  // Unsaved newly added Day 2 supports hotel suggestion and Day 1 canCopyToNextDay
  p.addDay()
  p.openPlaceEditor(tap({di:0, kind:'hotel'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.placeHabitSelect(tap({group:'hotel', value:'destination'}))
  await p.requestPlacementSuggestion()
  assert.equal(p.data.placeEditor.suggestion.canCopyToNextDay, true)
  p.closePlaceEditor()

  // In-flight suggestPlacement discarded when draft changes mid-request
  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  let releaseSuggest
  const expectedRev = p.draftRevision
  h.overrideAction = data => {
    if (data.action === 'trip.suggestPlacement') {
      return new Promise(resolve => {
        releaseSuggest = () => resolve({
          ok:true,
          data:{
            status:'suggested', basedOn:'draft', draftRevision:expectedRev, tripVersion:1, draftHash:'h1',
            recommended:{type:'insert', index:2}, recommendedReason:'旧建议', alternatives:[], warnings:[], distanceCompared:false
          }
        })
      })
    }
  }
  const inflight = p.requestPlacementSuggestion()
  await new Promise(r => setImmediate(r))
  p.moveSpot(tap({di:0, si:0, step:1}))
  releaseSuggest()
  await inflight
  h.overrideAction = null
  assert.equal(p.data.placeEditor.suggestion, null, 'stale in-flight suggestion must be discarded after draft mutation')

  // Cloud version CONFLICT surfaces error without auto-updating expectedVersion
  await h.direct('trip.update', {
    id:trip.id,
    expectedVersion:1,
    route:{...h.trips.routeOf(trip), note:'他端修改'}
  })
  await p.requestPlacementSuggestion()
  assert.equal(p.data.placeEditor.suggestion, null)
  assert.match(p.data.placeEditor.error, /版本已过时|已被更新/)
  assert.equal(p.data.trip.version, 1, 'must not silently refresh expectedVersion on conflict')
})

test('11. [P2 regression] stale place.search results are discarded when name, address, district, or visibility changes mid-flight', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([{items:[{name:'长堤', spotId:'changdi', period:'上午', durationMinutes:60, note:''}]}])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})

  // Hold slow search for '喜茶'
  let releaseOldSearch
  h.overrideAction = data => {
    if (data.action === 'place.search') {
      return new Promise(resolve => {
        releaseOldSearch = () => resolve({
          ok:true,
          data:{
            status:'candidate',
            items:[{id:'old-poi', name:'旧门店喜茶', address:'旧地址', district:'蓬江区', location:{lat:22.6, lng:113.08, coordinateSystem:'GCJ-02'}}]
          }
        })
      })
    }
  }
  const slowSearch = p.searchPlaceCandidates()
  await new Promise(r => setImmediate(r))

  // User edits name to '古井烧鹅' while slow search is still in flight
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'古井烧鹅'}})
  assert.equal(p.data.placeEditor.searching, false)
  releaseOldSearch()
  await slowSearch
  h.overrideAction = null

  assert.equal(p.data.placeEditor.candidates, null, 'stale search candidates must not reappear after query edit')
  assert.equal(p.data.placeEditor.name, '古井烧鹅', 'latest user input must be preserved')
  p.confirmPlaceCandidate(tap({index:0}))
  assert.equal(p.data.placeEditor.confirmedPlace, null)

  // Also test switching district mid-flight discards stale search
  h.overrideAction = data => {
    if (data.action === 'place.search') {
      return new Promise(resolve => {
        releaseOldSearch = () => resolve({
          ok:true,
          data:{status:'candidate', items:[{id:'old-poi-2', name:'旧区门店', address:'旧区', location:{lat:22.6, lng:113.08, coordinateSystem:'GCJ-02'}}]}
        })
      })
    }
  }
  const slowSearch2 = p.searchPlaceCandidates()
  await new Promise(r => setImmediate(r))
  p.placePickerChange({currentTarget:{dataset:{field:'districtIndex'}}, detail:{value:3}})
  releaseOldSearch()
  await slowSearch2
  h.overrideAction = null
  assert.equal(p.data.placeEditor.candidates, null)
})

test('12. [P2 regression] AI food sync failure navigates to saved trip without sending messages and retries idempotently', async () => {
  const h = await setupHarness({
    model:require('./agent-plan-model')([[{id:'chencun',period:'上午'}]])
  })
  const ai = h.page('ai/ai.js')
  ai.onLoad()
  ai.closeNotice()
  await ai.onShow()

  ai.onInput({detail:{value:'帮我规划新会区自驾1天游，2026-12-15出发'}})
  await ai.send()
  if (ai.data.plan && ai.data.plan.status === 'clarify') {
    ai.pickSpan(tap({v:1}))
    ai.pickTransport(tap({v:'drive'}))
    ai.pickPlanDate({detail:{value:'2026-12-15'}})
    await ai.submitClarify()
  }
  ai.toggleWantFood()
  await ai.confirmPlan()
  await new Promise(r => setTimeout(r, 20))
  const draftMsg = ai.data.msgs.findLast(m => m.draft && !m.draft.target)
  const foodChoice = ai.data.draftFoods[draftMsg.id].days[0].items[0]
  ai.toggleDraftFood(tap({id:draftMsg.id, di:0, fid:foodChoice.id}))

  // Fail the follow-up trip.update with uncertain network loss after chat.save succeeds
  let failOnce = true
  h.overrideAction = data => {
    if (data.action === 'trip.update' && failOnce) {
      failOnce = false
      throw new Error('network timeout')
    }
  }
  ai.saveDraft(tap({id:draftMsg.id}))
  h.modals.at(-1).success({confirm:true})
  await new Promise(r => setTimeout(r, 30))
  h.overrideAction = null

  const savedMsg = ai.data.msgs.find(m => m.id === draftMsg.id)
  assert.ok(savedMsg.savedTripId)
  assert.ok(ai.data.foodSync)
  assert.equal(ai.data.foodSync.tripId, savedMsg.savedTripId)
  assert.equal(ai.data.foodSync.uncertain, true)
  assert.equal(ai.data.foodSync.canRetry, true)

  // Put unsent text into input bar, tap openSavedTrip and retry -> MUST navigate, MUST send 0 chat.send messages!
  ai.onInput({detail:{value:'这条未发送文字绝不能被发出'}})
  const sendsBefore = h.calls.filter(c => c.action === 'chat.send').length
  const navBefore = h.navigation.length
  ai.openSavedTrip(tap({id:ai.data.foodSync.tripId}))
  ai.retry()
  assert.equal(h.calls.filter(c => c.action === 'chat.send').length, sendsBefore, 'clicking view trip must never send a chat message')
  assert.equal(h.navigation.length, navBefore + 2)
  assert.equal(h.navigation.at(-1), '/pages/cloud-trip/cloud-trip?id=' + savedMsg.savedTripId)

  // Retry food sync -> reuses identical requestId, does NOT call chat.save again, and persists localFoodIds!
  const savesBefore = h.calls.filter(c => c.action === 'chat.save').length
  const firstUpdateReqId = h.calls.filter(c => c.action === 'trip.update').at(-1).requestId
  await ai.retryFoodSync()
  const secondUpdateReqId = h.calls.filter(c => c.action === 'trip.update').at(-1).requestId
  assert.equal(secondUpdateReqId, firstUpdateReqId, 'idempotent retry reuses the exact same requestId')
  assert.equal(h.calls.filter(c => c.action === 'chat.save').length, savesBefore, 'must never duplicate chat.save')
  assert.equal(ai.data.foodSync, null)
  const syncedTrip = await h.direct('trip.get', {id:savedMsg.savedTripId})
  assert.deepEqual([...syncedTrip.days[0].localFoodIds], [foodChoice.id])
})

test('13. [P2 regression] addRestaurantFromFood from both detail view and foodPicker enters valid epoch, supports manual & habit placement, saves & reloads, and still blocks stale structural edits', async () => {
  const h = await setupHarness()
  const foodSearch = await h.direct('knowledge.search', {district:'新会区', cat:'food', limit:5})
  const foodItem = foodSearch.items[0]
  const trip = await h.createTrip([{
    localFoodIds:[foodItem.id],
    items:[
      {name:'新会陈皮村', spotId:'chencun', period:'上午', durationMinutes:90, note:''},
      {name:'新会人民会堂', spotId:'renminhuitang', period:'下午', durationMinutes:60, note:''}
    ]
  }])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  // Entry A: from detail view (!editing) saved localFood card -> addRestaurantFromFood -> habit suggestion -> apply -> save -> reload
  assert.equal(p.data.editing, false)
  p.addRestaurantFromFood(tap({di:0, name:foodItem.name, district:foodItem.district}))
  assert.equal(p.data.editing, true)
  assert.equal(p.data.placeEditor.targetEpoch, p.targetEpoch)
  assert.equal(p.data.placeEditor.draftRevision, p.draftRevision)

  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'古井烧鹅'}})
  p.placeTextInput({currentTarget:{dataset:{field:'addressInput'}}, detail:{value:''}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeHabitSelect(tap({group:'meal', value:'after-visits'}))
  await p.requestPlacementSuggestion()
  assert.equal(p.data.placeEditor.error, '')
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:2})
  p.applyPlaceEditor()
  assert.equal(p.data.placeEditor, null)
  assert.equal(p.data.form.days[0].items[2].name, '古井恒益烧鹅店')
  await p.save()
  await p.load()
  assert.equal(p.data.viewDays[0].orderedItems[2].name, '古井恒益烧鹅店')

  // Entry B: from edit-mode foodPicker candidate -> addRestaurantFromFood -> manual placement -> save -> reload
  await p.openFoodPicker(tap({di:0}))
  const candidateFood = p.data.foodPicker.groups[0].items[0]
  p.addRestaurantFromFood(tap({di:0, name:candidateFood.name, district:candidateFood.district}))
  assert.equal(p.data.foodPicker, null)
  assert.equal(p.data.placeEditor.targetEpoch, p.targetEpoch)
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  p.placeTextInput({currentTarget:{dataset:{field:'addressInput'}}, detail:{value:''}})
  p.placePickerChange({currentTarget:{dataset:{field:'districtIndex'}}, detail:{value:0}}) // 江门市
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:1}))
  p.placePickerChange({currentTarget:{dataset:{field:'insertIndex'}}, detail:{value:0}})
  p.applyPlaceEditor()
  assert.equal(p.data.placeEditor, null)
  assert.equal(p.data.form.days[0].items[0].name, '喜茶（汇悦大融城店）')

  // Structural mutation while editing an existing item MUST still invalidate the stale editor target
  p.editPlaceItem(tap({di:0, si:0}))
  p.moveSpot(tap({di:0, si:0, step:1}))
  assert.equal(p.data.placeEditor.targetStale, true)
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], [
    '新会陈皮村',
    '喜茶（汇悦大融城店）',
    '新会人民会堂',
    '古井恒益烧鹅店'
  ])
  await p.save()
  await p.load()
  assert.equal(p.data.viewDays[0].orderedItems[1].name, '喜茶（汇悦大融城店）')
})

test('14. [P2 regression] spotField period edit invalidates suggestions across all 4 stages (before, in-flight, displayed, modal pending) while preserving inputs', async () => {
  const h = await setupHarness()
  const trip = await h.createTrip([
    {
      items:[
        {name:'长堤历史文化街区', spotId:'changdi', period:'上午', durationMinutes:60, note:''},
        {name:'新会人民会堂', spotId:'renminhuitang', period:'上午', durationMinutes:60, note:''},
        {name:'新会陈皮村', spotId:'chencun', period:'下午', durationMinutes:90, note:''}
      ]
    },
    {items:[]}
  ])
  const p = h.page('cloud-trip/cloud-trip.js')
  p.onLoad({id:trip.id})
  await p.load()

  p.openPlaceEditor(tap({di:0, kind:'restaurant'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeHabitSelect(tap({group:'meal', value:'between-visits'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'喜茶'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  p.placeTextInput({currentTarget:{dataset:{field:'plannedArrival'}}, detail:{value:'12:15'}})
  p.placeTextInput({currentTarget:{dataset:{field:'note'}}, detail:{value:'保留用户输入备注'}})

  // Stage 1: Modify B's period BEFORE requesting suggestion ([上午, 上午, 下午] -> [上午, 下午, 下午])
  p.spotField({currentTarget:{dataset:{di:0, si:1, field:'period'}}, detail:{value:1}}) // 下午
  assert.equal(p.data.placeEditor.note, '保留用户输入备注')
  assert.equal(p.data.placeEditor.plannedArrival, '12:15')
  assert.ok(p.data.placeEditor.confirmedPlace)
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:1}, 'before-request period edit computes index=1 between A and B')

  // Stage 2: Modify B's period while suggestion request is IN FLIGHT
  p.spotField({currentTarget:{dataset:{di:0, si:1, field:'period'}}, detail:{value:0}}) // reset B to 上午
  let releaseInflight
  const staleRev = p.draftRevision
  h.overrideAction = data => {
    if (data.action === 'trip.suggestPlacement') {
      return new Promise(resolve => {
        releaseInflight = () => resolve({
          ok:true,
          data:{
            status:'suggested', basedOn:'draft', draftRevision:staleRev, tripVersion:1, draftHash:'h-stale',
            recommended:{type:'insert', index:2}, recommendedReason:'旧时段建议', alternatives:[], warnings:[], distanceCompared:false
          }
        })
      })
    }
  }
  const pendingReq = p.requestPlacementSuggestion()
  await new Promise(r => setImmediate(r))
  p.spotField({currentTarget:{dataset:{di:0, si:1, field:'period'}}, detail:{value:1}}) // change B to 下午 mid-flight!
  releaseInflight()
  await pendingReq
  h.overrideAction = null
  assert.equal(p.data.placeEditor.suggestion, null, 'in-flight stale suggestion must be discarded when period changes')
  assert.equal(p.data.placeEditor.note, '保留用户输入备注')

  // Stage 3: Modify B's period AFTER suggestion (index=2) is already DISPLAYED
  p.spotField({currentTarget:{dataset:{di:0, si:1, field:'period'}}, detail:{value:0}}) // B = 上午
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:2})
  // Now change B to 下午 -> displayed index=2 MUST be invalidated and cannot be applied!
  p.spotField({currentTarget:{dataset:{di:0, si:1, field:'period'}}, detail:{value:1}}) // B = 下午
  assert.equal(p.data.placeEditor.suggestion, null)
  assert.equal(p.data.placeEditor.selectedTarget, null)
  assert.match(p.data.placeEditor.error, /已失效/)
  assert.equal(p.data.placeEditor.note, '保留用户输入备注', 'user inputs preserved after suggestion invalidation')
  p.applyPlaceEditor()
  assert.equal(p.data.form.days[0].items.length, 3, 'stale suggestion must not be applied')

  // Re-requesting immediately uses latest [上午, 下午, 下午] without saving and lands at index=1!
  await p.requestPlacementSuggestion()
  assert.deepEqual({...p.data.placeEditor.selectedTarget}, {type:'insert', index:1})
  p.applyPlaceEditor()
  assert.deepEqual([...p.data.form.days[0].items.map(x => x.name)], [
    '长堤历史文化街区',
    '喜茶（江门万达店）',
    '新会人民会堂',
    '新会陈皮村'
  ])
  assert.equal(p.data.form.days[0].items[1].note, '保留用户输入备注')

  // Stage 4: Modify period while CONFIRMATION MODAL is pending (hotel destination + copyToNextDayOrigin)
  p.openPlaceEditor(tap({di:0, kind:'hotel'}))
  p.placeModeChange(tap({mode:'habit'}))
  p.placeHabitSelect(tap({group:'hotel', value:'destination'}))
  p.placeTextInput({currentTarget:{dataset:{field:'name'}}, detail:{value:'保利皇冠'}})
  await p.searchPlaceCandidates()
  p.confirmPlaceCandidate(tap({index:0}))
  await p.requestPlacementSuggestion()
  p.toggleCopyNextDay({detail:{value:true}})
  p.applyPlaceEditor()
  const pendingModal = h.modals.at(-1)
  assert.ok(pendingModal)

  // Mutate a spot's period while confirmation modal is open -> confirming old modal must NOT land!
  p.spotField({currentTarget:{dataset:{di:0, si:0, field:'period'}}, detail:{value:1}})
  pendingModal.success({confirm:true})
  assert.equal(p.data.form.days[0].routeEndpoints, undefined, 'stale confirmation modal must not land after period edit')
  assert.ok(p.data.placeEditor, 'editor stays open with inputs preserved')
  assert.equal(p.data.placeEditor.suggestion, null)

  // Re-requesting suggestion and confirming fresh modal succeeds cleanly
  await p.requestPlacementSuggestion()
  p.toggleCopyNextDay({detail:{value:true}})
  p.applyPlaceEditor()
  h.modals.at(-1).success({confirm:true})
  assert.equal(p.data.form.days[0].routeEndpoints.destination.name, '江门保利皇冠假日酒店')
  assert.equal(p.data.form.days[1].routeEndpoints.origin.name, '江门保利皇冠假日酒店')
})


test('endpoint editor searches nationwide and saves a confirmed out-of-province hotel',async()=>{
 const location={lat:39.9,lng:116.4,coordinateSystem:'GCJ-02'}
 const h=await setupHarness({maps:async()=>({items:[{id:'outside-hotel',name:'合成外地酒店',address:'合成北京市地址',location}]})})
 const trip=await h.createTrip([{items:[{name:'长堤历史文化街区',spotId:'changdi'}]}])
 const p=h.page('cloud-trip/cloud-trip.js')
 p.onLoad({id:trip.id});await p.load()
 p.openPlaceEditor(tap({di:0,kind:'hotel',role:'origin'}))
 p.placeTextInput({currentTarget:{dataset:{field:'name'}},detail:{value:'合成外地酒店'}})
 await p.searchPlaceCandidates()
 assert.equal(h.calls.find(c=>c.action==='place.search').data.district,'全国')
 assert.equal(p.data.placeEditor.candidates[0].name,'合成外地酒店')
 p.confirmPlaceCandidate(tap({index:0}));p.applyPlaceEditor();await p.save()
 assert.deepEqual(p.data.trip.days[0].routeEndpoints.origin.place.location,location)
})

test('manual map selection accepts out-of-province endpoints and still rejects invalid coordinates',async()=>{
 const h=await setupHarness()
 const trip=await h.createTrip([{items:[{name:'长堤历史文化街区',spotId:'changdi'}]}])
 const p=h.page('cloud-trip/cloud-trip.js')
 p.onLoad({id:trip.id});await p.load()
 p.openPlaceEditor(tap({di:0,kind:'hotel',role:'destination'}))
 p.data.features.chooseLocation=true
 h.chooseLocationMock=o=>o.success({name:'合成外地酒店',address:'合成上海市地址',latitude:31.2,longitude:121.5})
 p.chooseManualLocation()
 assert.equal(p.data.placeEditor.confirmedPlace?.location.lat,31.2)
 h.chooseLocationMock=o=>o.success({name:'无效地点',latitude:91,longitude:121.5})
 p.chooseManualLocation()
 assert.ok(p.data.placeEditor.error)
 assert.equal(p.data.placeEditor.confirmedPlace.location.lat,31.2)
 p.applyPlaceEditor();await p.save()
 assert.equal(p.data.trip.days[0].routeEndpoints.destination.place.location.lng,121.5)
})
