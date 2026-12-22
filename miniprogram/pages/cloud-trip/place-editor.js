const request = require('../../services/request')
const trips = require('../../services/trips')
const {getSpot} = require('../../data/spot-data')
const {POIS} = require('../../data/poi-knowledge')

const DISTRICTS = ['江门市','蓬江区','江海区','新会区','台山市','开平市','鹤山市','恩平市','全国']
const FOOD_DISTRICTS = DISTRICTS.slice(1, -1)
const MEAL_OPTIONS = [
  {value:'',label:'不标餐次'},
  {value:'breakfast',label:'早餐',period:'上午'},
  {value:'lunch',label:'午餐',period:'中午'},
  {value:'dinner',label:'晚餐',period:'晚上'},
  {value:'other',label:'加餐/茶点'}
]
const HABIT_MEALS = [
  {value:'before-visits',label:'先吃饭再去景点'},
  {value:'between-visits',label:'在两个景点之间吃'},
  {value:'after-visits',label:'逛完这一段再吃'}
]
const HABIT_HOTELS = [
  {value:'origin',label:'当天从酒店出发'},
  {value:'rest',label:'中途回酒店休息'},
  {value:'destination',label:'当天结束回酒店入住'}
]
const PLACE_ERRORS = {
  MAP_NOT_CONFIGURED:'地图检索服务尚未配置，暂无法核验地址坐标。',
  MAP_RATE_LIMITED:'地图查询次数暂时受限，请稍后再试。',
  MAP_TIMEOUT:'地图查询超时，请重试。',
  MAP_NOT_AUTHORIZED:'地图服务未开通地点检索权限。',
  MAP_UNAVAILABLE:'地图检索暂不可用，请稍后重试。'
}
const POI_BY_ID = new Map((POIS || []).map(p => [p.id, p]))

function utf8Bytes(text) {
  return encodeURIComponent(String(text || '')).replace(/%[0-9A-F]{2}/gi,'x').length
}

function validateSearchKeyword(raw) {
  const value = String(raw || '').trim()
  if (!value) return '请先输入店名或地址关键词'
  if (/https?:\/\/|weixin:\/\/|#小程序/i.test(value)) return '暂不支持直接粘贴分享链接，请输入店名、路名或商圈查找'
  if (/^-?\d+(\.\d+)?\s*[,，\s]\s*-?\d+(\.\d+)?$/.test(value)) return '请勿直接输入经纬度，请输入店名或地址关键词查找确认'
  if (value.length > 96 || utf8Bytes(value) > 96) return '搜索词过长（最多约 32 个汉字），请精简为店名加路名或商圈'
  return ''
}

function validArrival(value) {
  const v = String(value || '').trim()
  if (!v) return true
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
}

function totalFormLocations(days) {
  return (days || []).reduce((sum, day) => {
    const ep = day.routeEndpoints || {}
    return sum + (day.items || []).length + (ep.origin ? 1 : 0) + (ep.destination ? 1 : 0)
  }, 0)
}

function editorQueryKey(pe) {
  if (!pe) return ''
  return [pe.kind || '', pe.districtIndex || 0, String(pe.name || '').trim(), String(pe.addressInput || '').trim()].join('|')
}

function editorHabitKey(pe) {
  if (!pe) return ''
  return pe.kind === 'hotel' ? (pe.habitHotel || '') : (pe.habitMeal || '')
}

function buildRouteForSuggestion(form, dayIndex, editTarget) {
  const route = trips.routeOf(form)
  const day = route.days && route.days[dayIndex]
  if (!day || !editTarget) return route
  if (editTarget.type === 'item') {
    if (editTarget.si >= 0 && editTarget.si < day.items.length) {
      day.items.splice(editTarget.si, 1)
    }
  } else if (editTarget.type === 'endpoint' && day.routeEndpoints) {
    delete day.routeEndpoints[editTarget.role]
    if (!day.routeEndpoints.origin && !day.routeEndpoints.destination) delete day.routeEndpoints
  }
  return route
}

function inferDayDistricts(day) {
  const found = []
  const add = d => { if (d && FOOD_DISTRICTS.includes(d) && !found.includes(d)) found.push(d) }
  for (const item of (day && day.items) || []) {
    const spot = item.spotId && getSpot(item.spotId)
    if (spot && spot.district) add(spot.district)
    const poi = item.poiId && POI_BY_ID.get(item.poiId)
    if (poi && poi.district) add(poi.district)
    const addr = item.place && item.place.address || ''
    for (const d of FOOD_DISTRICTS) if (addr.includes(d)) add(d)
  }
  const ep = day && day.routeEndpoints || {}
  for (const node of [ep.origin, ep.destination]) {
    const addr = node && node.place && node.place.address || ''
    for (const d of FOOD_DISTRICTS) if (addr.includes(d)) add(d)
  }
  return found
}

function mealPosition(items, meal) {
  if (meal === 'breakfast') return 0
  const later = meal === 'lunch' ? ['下午','晚上'] : ['晚上']
  const index = items.findIndex(item => {
    if (item.meal === 'lunch' || item.meal === 'breakfast') return false
    if (item.meal === 'dinner') return meal === 'lunch'
    return later.includes(item.period)
  })
  return index < 0 ? items.length : index
}

function buildInsertLabels(items) {
  const list = items || []
  if (!list.length) return ['作为当天第 1 站']
  return [
    '排在当天最前（第 1 站「' + list[0].name + '」之前）',
    ...list.map((it, idx) => '排在第 ' + (idx + 1) + ' 站「' + it.name + '」之后')
  ]
}

function buildReplaceLabels(items) {
  return (items || []).map((it, idx) => '替换第 ' + (idx + 1) + ' 站「' + it.name + '」')
}

function targetLabel(target, items) {
  if (!target) return ''
  if (target.type === 'origin') return '设为当天出发起点'
  if (target.type === 'destination') return '设为当天结束终点'
  if (target.type === 'insert') {
    const idx = Number(target.index) || 0
    const list = items || []
    if (!list.length) return '放入当天第 1 站'
    if (idx <= 0) return '插入到第 1 站「' + list[0].name + '」之前'
    const prev = list[Math.min(idx - 1, list.length - 1)]
    return '插入到第 ' + Math.min(idx, list.length) + ' 站「' + prev.name + '」之后'
  }
  return ''
}

function makeEditorState(form, dayIndex, kind, opts = {}) {
  const day = form.days[dayIndex] || {items:[]}
  const items = day.items || []
  const districts = inferDayDistricts(day)
  const preferredDistrict = opts.district && DISTRICTS.includes(opts.district) ? opts.district : (kind === 'hotel' && opts.hotelRole !== 'insert' ? '全国' : (districts[0] || '江门市'))
  const districtIndex = Math.max(0, DISTRICTS.indexOf(preferredDistrict))
  const period = opts.period || (kind === 'restaurant' ? '未定' : '下午')
  const mealIndex = Math.max(0, MEAL_OPTIONS.findIndex(m => m.value === (opts.meal || '')))
  return {
    dayIndex,
    kind, // 'restaurant' | 'hotel'
    editTarget:opts.editTarget || null, // {type:'item',si} | {type:'endpoint',role:'origin'|'destination'} | null
    name:opts.name || '',
    addressInput:opts.addressInput || '',
    districtIndex,
    districts:DISTRICTS,
    period,
    mealOptions:MEAL_OPTIONS,
    mealIndex,
    habitMeals:HABIT_MEALS,
    habitMeal:opts.habitMeal || 'between-visits',
    habitHotels:HABIT_HOTELS,
    habitHotel:opts.habitHotel || 'destination',
    durationMinutes:opts.durationMinutes != null ? String(opts.durationMinutes) : '',
    plannedArrival:opts.plannedArrival || '',
    note:opts.note || '',
    confirmedPlace:opts.confirmedPlace ? JSON.parse(JSON.stringify(opts.confirmedPlace)) : null,
    candidates:null,
    candidateQueryKey:'',
    searching:false,
    mode:opts.mode || 'manual', // 'manual' | 'habit'
    manualAction:opts.manualAction || 'insert', // 'insert' | 'replace' | 'update'
    hotelRole:opts.hotelRole || (kind === 'hotel' ? 'destination' : 'insert'), // 'origin' | 'destination' | 'insert'
    insertIndex:opts.insertIndex != null ? opts.insertIndex : items.length,
    replaceIndex:opts.replaceIndex != null ? opts.replaceIndex : 0,
    insertLabels:buildInsertLabels(items),
    replaceLabels:buildReplaceLabels(items),
    canCopyNextDay:dayIndex < form.days.length - 1,
    copyToNextDayOrigin:false,
    suggesting:false,
    suggestion:null,
    selectedTarget:null,
    targetEpoch:opts.targetEpoch || 0,
    draftRevision:opts.draftRevision || 0,
    targetStale:false,
    error:''
  }
}

module.exports = {
  DISTRICTS,
  FOOD_DISTRICTS,
  POI_BY_ID,
  utf8Bytes,
  validateSearchKeyword,
  inferDayDistricts,

  _mountPlaceEditor(dayIndex, kind, opts = {}) {
    if (!this.data.form || !this.data.form.days[dayIndex]) return
    this.searchReqId = (this.searchReqId || 0) + 1
    this.suggestReqId = (this.suggestReqId || 0) + 1
    this.applyModalId = (this.applyModalId || 0) + 1
    const state = makeEditorState(this.data.form, dayIndex, kind, {
      ...opts,
      targetEpoch:this.targetEpoch || 0,
      draftRevision:this.draftRevision || 0
    })
    if (opts.customInsertLabels) state.insertLabels = opts.customInsertLabels
    this.setData({placeEditor:state, foodPicker:null}, () => {
      const editor = this.data.placeEditor
      if (!this.hidden && editor?.dayIndex === dayIndex && editor.kind === kind && typeof wx.pageScrollTo === 'function') {
        wx.pageScrollTo({selector:'#trip-place-editor', duration:200})
      }
    })
  },

  onDraftFieldChanged(detail) {
    this.draftRevision = (this.draftRevision || 0) + 1
    this.applyModalId = (this.applyModalId || 0) + 1
    const pe = this.data.placeEditor
    if (!pe) return
    const hadSuggestion = Boolean(pe.suggesting || pe.suggestion || pe.selectedTarget)
    if (hadSuggestion) {
      this.suggestReqId = (this.suggestReqId || 0) + 1
    }
    const patch = {
      'placeEditor.draftRevision':this.draftRevision,
      'placeEditor.suggesting':false,
      'placeEditor.suggestion':null,
      'placeEditor.selectedTarget':null
    }
    if (detail && pe.editTarget && pe.editTarget.type === 'item' && Number(detail.di) === pe.dayIndex && Number(detail.si) === pe.editTarget.si) {
      if (detail.field === 'period') patch['placeEditor.period'] = detail.value
      if (detail.field === 'durationMinutes') patch['placeEditor.durationMinutes'] = detail.value != null ? String(detail.value) : ''
      if (detail.field === 'note') patch['placeEditor.note'] = detail.value || ''
    }
    if (hadSuggestion) {
      patch['placeEditor.error'] = '草稿时段或内容已更新，旧的位置建议已失效，请重新点击「获取位置建议」'
    }
    this.setData(patch)
  },

  onDraftStructureChanged() {
    this.targetEpoch = (this.targetEpoch || 0) + 1
    this.draftRevision = (this.draftRevision || 0) + 1
    this.applyModalId = (this.applyModalId || 0) + 1
    const pe = this.data.placeEditor
    if (!pe) return
    if (pe.suggesting || pe.suggestion || pe.selectedTarget) {
      this.suggestReqId = (this.suggestReqId || 0) + 1
    }
    const days = (this.data.form && this.data.form.days) || []
    const day = days[pe.dayIndex]
    if (!day) {
      this.closePlaceEditor()
      return
    }
    const patch = {
      'placeEditor.draftRevision':this.draftRevision,
      'placeEditor.suggesting':false,
      'placeEditor.suggestion':null,
      'placeEditor.selectedTarget':null,
      'placeEditor.canCopyNextDay':pe.dayIndex < days.length - 1,
      'placeEditor.copyToNextDayOrigin':pe.dayIndex < days.length - 1 ? pe.copyToNextDayOrigin : false
    }
    if (pe.editTarget) {
      patch['placeEditor.targetStale'] = true
      patch['placeEditor.editTarget'] = null
      patch['placeEditor.error'] = '草稿地点顺序或结构已变动，原编辑目标已失效，请重新点击对应地点编辑（未覆盖其他地点）。'
    } else {
      const items = day.items || []
      patch['placeEditor.targetEpoch'] = this.targetEpoch
      patch['placeEditor.insertLabels'] = buildInsertLabels(items)
      patch['placeEditor.replaceLabels'] = buildReplaceLabels(items)
      patch['placeEditor.insertIndex'] = Math.min(pe.insertIndex, items.length)
      patch['placeEditor.replaceIndex'] = items.length ? Math.min(pe.replaceIndex, items.length - 1) : 0
      if (pe.suggestion || pe.suggesting) {
        patch['placeEditor.error'] = '草稿已变动，旧的位置建议已失效，请重新确认位置。'
      }
    }
    this.setData(patch)
  },

  ensureEditingForDay() {
    if (!this.data.editing) this.edit()
    return Boolean(this.data.editing && this.data.form)
  },

  openPlaceEditor(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline) return
    if (!this.ensureEditingForDay()) return
    const dayIndex = Number(e.currentTarget.dataset.di)
    const kind = e.currentTarget.dataset.kind === 'hotel' ? 'hotel' : 'restaurant'
    const role = e.currentTarget.dataset.role || ''
    const opts = {}
    if (kind === 'hotel' && (role === 'origin' || role === 'destination' || role === 'insert')) opts.hotelRole = role
    this._mountPlaceEditor(dayIndex, kind, opts)
  },

  editPlaceItem(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || !this.data.editing || !this.data.form) return
    const dayIndex = Number(e.currentTarget.dataset.di)
    const si = Number(e.currentTarget.dataset.si)
    const day = this.data.form.days[dayIndex]
    const item = day && day.items && day.items[si]
    if (!item) return
    const kind = item.kind === 'hotel' ? 'hotel' : 'restaurant'
    const otherItems = day.items.filter((_, idx) => idx !== si)
    this._mountPlaceEditor(dayIndex, kind, {
      editTarget:{type:'item', si},
      name:item.name || '',
      addressInput:item.place && item.place.address || '',
      period:item.period || '未定',
      meal:item.meal || '',
      durationMinutes:item.durationMinutes,
      plannedArrival:item.plannedArrival || '',
      note:item.note || '',
      confirmedPlace:item.place || null,
      manualAction:'update',
      hotelRole:'insert',
      insertIndex:Math.min(si, otherItems.length),
      customInsertLabels:buildInsertLabels(otherItems)
    })
  },

  editEndpoint(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || !this.data.editing || !this.data.form) return
    const dayIndex = Number(e.currentTarget.dataset.di)
    const role = e.currentTarget.dataset.role === 'origin' ? 'origin' : 'destination'
    const day = this.data.form.days[dayIndex]
    if (!day) return
    const existing = day.routeEndpoints && day.routeEndpoints[role]
    this._mountPlaceEditor(dayIndex, 'hotel', {
      editTarget:existing ? {type:'endpoint', role} : null,
      name:existing && existing.name || '',
      addressInput:existing && existing.place && existing.place.address || '',
      confirmedPlace:existing && existing.place || null,
      hotelRole:role
    })
  },

  removeEndpoint(e) {
    if (this.data.saving || this.pendingMutation || !this.data.form) return
    const di = Number(e.currentTarget.dataset.di)
    const role = e.currentTarget.dataset.role === 'origin' ? 'origin' : 'destination'
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    const ep = days[di] && days[di].routeEndpoints
    if (!ep || !ep[role]) return
    delete ep[role]
    if (!ep.origin && !ep.destination) delete days[di].routeEndpoints
    this.closeRoutePreview()
    this.setData({'form.days':days})
    this.onDraftStructureChanged()
  },

  copyEndpointToRest(e) {
    if (this.data.saving || this.pendingMutation || !this.data.form) return
    const di = Number(e.currentTarget.dataset.di)
    const role = e.currentTarget.dataset.role === 'origin' ? 'origin' : 'destination'
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    const node = days[di] && days[di].routeEndpoints && days[di].routeEndpoints[role]
    if (!node || !node.place) return
    if (totalFormLocations(days) >= 100) {
      wx.showToast({title:'行程总地点数已达 100 上限',icon:'none'})
      return
    }
    days[di].items.push({
      name:node.name,
      spotId:'',
      kind:'hotel',
      place:JSON.parse(JSON.stringify(node.place)),
      period:'下午',
      durationMinutes:60,
      note:'中途回酒店休息'
    })
    this.closeRoutePreview()
    this.setData({'form.days':days})
    this.onDraftStructureChanged()
  },

  closePlaceEditor() {
    this.searchReqId = (this.searchReqId || 0) + 1
    this.suggestReqId = (this.suggestReqId || 0) + 1
    this.applyModalId = (this.applyModalId || 0) + 1
    if (this.data.placeEditor) this.setData({placeEditor:null})
  },

  placeKindSwitch(e) {
    const pe = this.data.placeEditor
    if (!pe) return
    const kind = e.currentTarget.dataset.kind === 'hotel' ? 'hotel' : 'restaurant'
    if (kind === pe.kind) return
    this.searchReqId = (this.searchReqId || 0) + 1
    this.suggestReqId = (this.suggestReqId || 0) + 1
    this.setData({
      'placeEditor.kind':kind,
      'placeEditor.hotelRole':kind === 'hotel' ? 'destination' : 'insert',
      'placeEditor.mealIndex':0,
      'placeEditor.period':kind === 'restaurant' ? '未定' : '下午',
      'placeEditor.searching':false,
      'placeEditor.candidates':null,
      'placeEditor.candidateQueryKey':'',
      'placeEditor.suggesting':false,
      'placeEditor.suggestion':null,
      'placeEditor.selectedTarget':null,
      'placeEditor.copyToNextDayOrigin':false,
      'placeEditor.error':''
    })
  },

  placeTextInput(e) {
    const pe = this.data.placeEditor
    if (!pe) return
    const field = e.currentTarget.dataset.field
    const value = e.detail.value
    const patch = {['placeEditor.' + field]:value, 'placeEditor.error':''}
    if (field === 'name' || field === 'addressInput') {
      this.searchReqId = (this.searchReqId || 0) + 1
      this.suggestReqId = (this.suggestReqId || 0) + 1
      patch['placeEditor.searching'] = false
      patch['placeEditor.candidates'] = null
      patch['placeEditor.candidateQueryKey'] = ''
      patch['placeEditor.suggesting'] = false
      patch['placeEditor.suggestion'] = null
      patch['placeEditor.selectedTarget'] = null
      if (pe.confirmedPlace) {
        patch['placeEditor.confirmedPlace'] = null
        patch['placeEditor.error'] = '名称或地址已改动，请重新查找并确认具体地点'
      }
    }
    this.setData(patch)
  },

  placePickerChange(e) {
    const pe = this.data.placeEditor
    if (!pe) return
    const field = e.currentTarget.dataset.field
    const v = Number(e.detail.value)
    const patch = {'placeEditor.error':''}
    if (field === 'districtIndex') {
      this.searchReqId = (this.searchReqId || 0) + 1
      this.suggestReqId = (this.suggestReqId || 0) + 1
      patch['placeEditor.districtIndex'] = v
      patch['placeEditor.searching'] = false
      patch['placeEditor.candidates'] = null
      patch['placeEditor.candidateQueryKey'] = ''
      patch['placeEditor.suggesting'] = false
      patch['placeEditor.suggestion'] = null
      patch['placeEditor.selectedTarget'] = null
    } else if (field === 'period') {
      patch['placeEditor.period'] = this.data.periods[v] || '未定'
    } else if (field === 'mealIndex') {
      const meal = MEAL_OPTIONS[v]
      if (!meal) return
      patch['placeEditor.mealIndex'] = v
      patch['placeEditor.period'] = meal.period || '未定'
      if (meal.period && !pe.positionChosen && pe.manualAction !== 'replace') {
        const day = this.data.form.days[pe.dayIndex]
        const items = day.items.filter((_, i) => i !== pe.editTarget?.si)
        patch['placeEditor.insertIndex'] = mealPosition(items, meal.value)
        patch['placeEditor.manualAction'] = 'insert'
      }
    } else if (field === 'insertIndex') {
      patch['placeEditor.insertIndex'] = v
      patch['placeEditor.positionChosen'] = true
    } else if (field === 'replaceIndex') {
      patch['placeEditor.replaceIndex'] = v
    }
    this.setData(patch)
  },

  placeModeChange(e) {
    const pe = this.data.placeEditor
    if (!pe || pe.searching || pe.suggesting) return
    const mode = e.currentTarget.dataset.mode === 'habit' ? 'habit' : 'manual'
    this.setData({'placeEditor.mode':mode, 'placeEditor.error':''})
  },

  placeManualAction(e) {
    const pe = this.data.placeEditor
    if (!pe) return
    const action = e.currentTarget.dataset.action
    if (!['insert','replace','update'].includes(action)) return
    this.setData({'placeEditor.manualAction':action, 'placeEditor.positionChosen':true, 'placeEditor.error':''})
  },

  placeHotelRole(e) {
    const pe = this.data.placeEditor
    if (!pe) return
    const role = e.currentTarget.dataset.role
    if (!['origin','destination','insert'].includes(role)) return
    this.setData({
      'placeEditor.hotelRole':role,
      'placeEditor.copyToNextDayOrigin':role === 'destination' ? pe.copyToNextDayOrigin : false,
      'placeEditor.error':''
    })
  },

  placeHabitSelect(e) {
    const pe = this.data.placeEditor
    if (!pe || pe.suggesting) return
    const {group, value} = e.currentTarget.dataset
    if (group === 'meal') this.setData({'placeEditor.habitMeal':value, 'placeEditor.suggestion':null, 'placeEditor.selectedTarget':null, 'placeEditor.error':''})
    if (group === 'hotel') this.setData({'placeEditor.habitHotel':value, 'placeEditor.suggestion':null, 'placeEditor.selectedTarget':null, 'placeEditor.copyToNextDayOrigin':false, 'placeEditor.error':''})
  },

  toggleCopyNextDay(e) {
    const pe = this.data.placeEditor
    if (!pe || !pe.canCopyNextDay) return
    const checked = typeof e?.detail?.value === 'boolean' ? e.detail.value : !pe.copyToNextDayOrigin
    this.setData({'placeEditor.copyToNextDayOrigin':checked})
  },

  async searchPlaceCandidates() {
    const pe = this.data.placeEditor
    if (!pe || pe.searching || pe.suggesting) return
    const combined = [pe.name.trim(), pe.addressInput.trim()].filter(Boolean).join(' ').trim()
    const invalid = validateSearchKeyword(combined)
    if (invalid) {
      this.setData({'placeEditor.error':invalid, 'placeEditor.candidates':null, 'placeEditor.candidateQueryKey':''})
      return
    }
    const queryKey = editorQueryKey(pe)
    const reqId = this.searchReqId = (this.searchReqId || 0) + 1
    this.setData({'placeEditor.searching':true, 'placeEditor.error':'', 'placeEditor.candidates':null, 'placeEditor.candidateQueryKey':''})
    try {
      const payload = {
        keyword:combined,
        district:DISTRICTS[pe.districtIndex] || '江门市',
        ...(pe.kind === 'restaurant' ? {category:'food'} : {}),
        limit:8
      }
      const res = await request.call('place.search', payload)
      if (reqId !== this.searchReqId || this.hidden || !this.data.placeEditor || editorQueryKey(this.data.placeEditor) !== queryKey) return
      if (res.status === 'unverified') {
        this.setData({'placeEditor.error':PLACE_ERRORS[res.reason] || '地图检索暂不可用，请稍后重试。'})
        return
      }
      if (!res.items || !res.items.length) {
        this.setData({'placeEditor.error':'未找到匹配地点，请补充行政区、路名或分店名后重试（当前输入已保留）。'})
        return
      }
      this.setData({'placeEditor.candidates':res.items, 'placeEditor.candidateQueryKey':queryKey})
    } catch (err) {
      if (reqId === this.searchReqId && !this.hidden && this.data.placeEditor && editorQueryKey(this.data.placeEditor) === queryKey) {
        this.setData({'placeEditor.error':err.message || '查找失败，请检查网络后重试'})
      }
    } finally {
      if (reqId === this.searchReqId && this.data.placeEditor) {
        this.setData({'placeEditor.searching':false})
      }
    }
  },

  confirmPlaceCandidate(e) {
    const pe = this.data.placeEditor
    if (!pe || !pe.candidates) return
    if (pe.candidateQueryKey && pe.candidateQueryKey !== editorQueryKey(pe)) {
      this.setData({'placeEditor.candidates':null, 'placeEditor.candidateQueryKey':'', 'placeEditor.error':'检索条件已变化，请重新查找后再确认地点'})
      return
    }
    const cand = pe.candidates[Number(e.currentTarget.dataset.index)]
    if (!cand || !cand.location) return
    const confirmedPlace = {
      address:cand.address || '',
      location:{
        lat:Number(cand.location.lat),
        lng:Number(cand.location.lng),
        coordinateSystem:cand.location.coordinateSystem || 'GCJ-02'
      },
      source:'user-confirmed'
    }
    if (cand.id) confirmedPlace.providerPoiId = cand.id
    this.searchReqId = (this.searchReqId || 0) + 1
    this.suggestReqId = (this.suggestReqId || 0) + 1
    this.setData({
      'placeEditor.name':cand.name || pe.name,
      'placeEditor.addressInput':cand.address || pe.addressInput,
      'placeEditor.confirmedPlace':confirmedPlace,
      'placeEditor.candidates':null,
      'placeEditor.candidateQueryKey':'',
      'placeEditor.suggestion':null,
      'placeEditor.selectedTarget':null,
      'placeEditor.error':''
    })
  },

  clearConfirmedPlace() {
    if (!this.data.placeEditor) return
    this.suggestReqId = (this.suggestReqId || 0) + 1
    this.setData({
      'placeEditor.confirmedPlace':null,
      'placeEditor.suggestion':null,
      'placeEditor.selectedTarget':null,
      'placeEditor.error':''
    })
  },

  chooseManualLocation() {
    const pe = this.data.placeEditor
    if (!pe || pe.searching || pe.suggesting) return
    if (!this.data.features || !this.data.features.chooseLocation || typeof wx.chooseLocation !== 'function') {
      this.setData({'placeEditor.error':'当前小程序未申请定位选点权限，请通过上方关键词搜索确认地点。'})
      return
    }
    const reqId = this.searchReqId = (this.searchReqId || 0) + 1
    wx.chooseLocation({
      success:res => {
        if (reqId !== this.searchReqId || this.hidden || !this.data.placeEditor) return
        const lat = Number(res.latitude), lng = Number(res.longitude)
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 3 || lat > 54 || lng < 73 || lng > 136) {
          this.setData({'placeEditor.error':'所选位置坐标无效或超出国内地图可用范围，请重新选择。'})
          return
        }
        const cur = this.data.placeEditor
        this.suggestReqId = (this.suggestReqId || 0) + 1
        this.setData({
          'placeEditor.name':cur.name.trim() || res.name || '',
          'placeEditor.addressInput':res.address || cur.addressInput || '',
          'placeEditor.confirmedPlace':{
            address:res.address || '',
            location:{lat, lng, coordinateSystem:'GCJ-02'},
            source:'user-confirmed'
          },
          'placeEditor.candidates':null,
          'placeEditor.candidateQueryKey':'',
          'placeEditor.suggestion':null,
          'placeEditor.selectedTarget':null,
          'placeEditor.error':''
        })
      },
      fail:err => {
        if (reqId !== this.searchReqId || !this.data.placeEditor) return
        const msg = String(err && err.errMsg || '')
        if (/cancel/i.test(msg)) return
        this.setData({'placeEditor.error':'未能打开地图选点，请改用关键词查找确认。'})
      }
    })
  },

  async requestPlacementSuggestion() {
    const pe = this.data.placeEditor
    if (!pe || pe.searching || pe.suggesting) return
    if (pe.targetStale || pe.targetEpoch !== (this.targetEpoch || 0)) {
      this.setData({'placeEditor.error':'草稿地点顺序或结构已变动，原编辑目标已失效，请重新点击对应地点编辑。'})
      return
    }
    const name = pe.name.trim()
    if (!name || name.length > 80) {
      this.setData({'placeEditor.error':'请先填写 1–80 字的地点名称'})
      return
    }
    if (!pe.confirmedPlace) {
      this.setData({'placeEditor.error':'请先查找并确认具体地点坐标，再获取位置建议'})
      return
    }
    if (!this.data.trip || !this.data.form || !this.data.form.days[pe.dayIndex]) {
      this.setData({'placeEditor.error':'当前日期草稿不可用，请刷新后重试'})
      return
    }
    const routeForSuggestion = buildRouteForSuggestion(this.data.form, pe.dayIndex, pe.editTarget)
    const expectedVersion = this.data.trip.version
    const draftRevision = this.draftRevision || 0
    const reqTargetEpoch = this.targetEpoch || 0
    const queryKey = editorQueryKey(pe)
    const habitKey = editorHabitKey(pe)
    const reqDayIndex = pe.dayIndex
    const reqId = this.suggestReqId = (this.suggestReqId || 0) + 1
    this.setData({'placeEditor.suggesting':true, 'placeEditor.error':'', 'placeEditor.suggestion':null, 'placeEditor.selectedTarget':null})
    try {
      const habits = pe.kind === 'hotel' ? {hotelUse:pe.habitHotel} : {mealPlacement:pe.habitMeal}
      const res = await trips.suggestPlacement(this.tripId, pe.dayIndex + 1, {
        name,
        kind:pe.kind,
        place:pe.confirmedPlace
      }, habits, {
        route:routeForSuggestion,
        expectedVersion,
        draftRevision
      })
      const cur = this.data.placeEditor
      if (
        reqId !== this.suggestReqId ||
        draftRevision !== (this.draftRevision || 0) ||
        reqTargetEpoch !== (this.targetEpoch || 0) ||
        this.hidden ||
        !cur ||
        cur.targetStale ||
        cur.dayIndex !== reqDayIndex ||
        editorQueryKey(cur) !== queryKey ||
        editorHabitKey(cur) !== habitKey ||
        !this.data.trip ||
        this.data.trip.version !== expectedVersion ||
        res.basedOn !== 'draft' ||
        res.draftRevision !== draftRevision ||
        res.tripVersion !== expectedVersion
      ) return
      if (res.status === 'unavailable' || !res.recommended) {
        const msg = res.reason === 'TRIP_LOCATION_LIMIT'
          ? '当前行程地点与起终点总数已达 100 个上限，请先移除部分地点。'
          : '暂无法生成位置建议，可切换到「直接手排」放入。'
        this.setData({'placeEditor.error':msg})
        return
      }
      const basisItems = (routeForSuggestion.days[pe.dayIndex] && routeForSuggestion.days[pe.dayIndex].items) || []
      const options = [
        {target:res.recommended, label:targetLabel(res.recommended, basisItems) + '（推荐）', reason:res.recommendedReason || ''},
        ...(res.alternatives || []).map(alt => ({target:alt, label:targetLabel(alt, basisItems), reason:alt.reason || ''}))
      ]
      this.setData({
        'placeEditor.suggestion':{
          ...res,
          targetEpoch:reqTargetEpoch,
          draftRevision,
          tripVersion:res.tripVersion,
          draftHash:res.draftHash || '',
          queryKey,
          habitKey,
          options,
          selectedIndex:0
        },
        'placeEditor.selectedTarget':res.recommended,
        'placeEditor.copyToNextDayOrigin':false
      })
    } catch (err) {
      if (reqId === this.suggestReqId && draftRevision === (this.draftRevision || 0) && this.data.placeEditor) {
        const msg = err && err.code === 'CONFLICT'
          ? '云端行程已被更新，当前草稿版本已过时；请先核对最新路线或刷新后再获取位置建议（当前草稿已保留）。'
          : (err && err.message || '未能获取位置建议，可改用直接手排')
        this.setData({'placeEditor.error':msg})
      }
    } finally {
      if (reqId === this.suggestReqId && this.data.placeEditor) {
        this.setData({'placeEditor.suggesting':false})
      }
    }
  },

  selectSuggestionOption(e) {
    const pe = this.data.placeEditor
    if (!pe || !pe.suggestion) return
    const idx = Number(e.currentTarget.dataset.index)
    const opt = pe.suggestion.options[idx]
    if (!opt) return
    this.setData({
      'placeEditor.suggestion.selectedIndex':idx,
      'placeEditor.selectedTarget':opt.target,
      'placeEditor.copyToNextDayOrigin':opt.target.type === 'destination' ? pe.copyToNextDayOrigin : false
    })
  },

  applyPlaceEditor() {
    const pe = this.data.placeEditor
    if (!pe || this.data.saving || this.pendingMutation || !this.data.form) return
    const expectedTargetEpoch = this.targetEpoch || 0
    const expectedDraftRev = this.draftRevision || 0
    if (pe.targetStale || pe.targetEpoch !== expectedTargetEpoch) {
      this.setData({'placeEditor.error':'草稿安排已变动，原编辑目标已失效，请重新点击对应地点编辑（未覆盖其他地点）。'})
      return
    }
    const name = pe.name.trim()
    if (!name || name.length > 80) {
      this.setData({'placeEditor.error':'请填写 1–80 字的地点名称'})
      return
    }
    if (!pe.confirmedPlace || !pe.confirmedPlace.location) {
      this.setData({'placeEditor.error':'请先查找并点选确认具体地点（仅输入文字不会写入行程）'})
      return
    }
    if (!validArrival(pe.plannedArrival)) {
      this.setData({'placeEditor.error':'计划到店时间请按 HH:mm 填写（如 12:30），或留空'})
      return
    }
    let durationMinutes = null
    if (String(pe.durationMinutes || '').trim() !== '') {
      const n = Number(pe.durationMinutes)
      if (!Number.isInteger(n) || n < 1 || n > 1440) {
        this.setData({'placeEditor.error':'停留时长请填写 1–1440 的整数分钟，或留空'})
        return
      }
      durationMinutes = n
    }

    let resolvedTarget = null
    if (pe.mode === 'habit') {
      const sug = pe.suggestion
      if (
        !pe.selectedTarget ||
        !sug ||
        sug.basedOn !== 'draft' ||
        sug.targetEpoch !== expectedTargetEpoch ||
        sug.draftRevision !== expectedDraftRev ||
        sug.tripVersion !== (this.data.trip && this.data.trip.version) ||
        sug.queryKey !== editorQueryKey(pe) ||
        sug.habitKey !== editorHabitKey(pe)
      ) {
        this.setData({'placeEditor.error':'位置建议已过期或尚未获取，请重新点击「获取位置建议」，或切换到「直接手排」'})
        return
      }
      resolvedTarget = pe.selectedTarget
    } else if (pe.kind === 'hotel') {
      if (pe.hotelRole === 'origin') resolvedTarget = {type:'origin'}
      else if (pe.hotelRole === 'destination') resolvedTarget = {type:'destination'}
      else resolvedTarget = {type:'insert', index:pe.insertIndex}
    } else {
      if (pe.manualAction === 'update' && pe.editTarget && pe.editTarget.type === 'item') resolvedTarget = {type:'update', index:pe.editTarget.si}
      else if (pe.manualAction === 'replace') resolvedTarget = {type:'replace', index:pe.replaceIndex}
      else resolvedTarget = {type:'insert', index:pe.insertIndex}
    }

    const days = JSON.parse(JSON.stringify(this.data.form.days))
    const day = days[pe.dayIndex]
    if (!day) return
    const prompts = []

    // Remove old slot first if editing/converting an existing item or endpoint
    if (pe.editTarget) {
      if (pe.editTarget.type === 'item' && resolvedTarget.type !== 'update') {
        day.items.splice(pe.editTarget.si, 1)
      } else if (pe.editTarget.type === 'endpoint' && day.routeEndpoints) {
        const sameEndpoint = resolvedTarget.type === pe.editTarget.role
        if (!sameEndpoint) {
          delete day.routeEndpoints[pe.editTarget.role]
          if (!day.routeEndpoints.origin && !day.routeEndpoints.destination) delete day.routeEndpoints
        }
      }
    }

    const currentEndpoints = day.routeEndpoints || {}
    if (resolvedTarget.type === 'origin' && currentEndpoints.origin && !(pe.editTarget && pe.editTarget.type === 'endpoint' && pe.editTarget.role === 'origin')) {
      prompts.push('将替换第 ' + (pe.dayIndex + 1) + ' 天原有的出发起点「' + currentEndpoints.origin.name + '」。')
    }
    if (resolvedTarget.type === 'destination' && currentEndpoints.destination && !(pe.editTarget && pe.editTarget.type === 'endpoint' && pe.editTarget.role === 'destination')) {
      prompts.push('将替换第 ' + (pe.dayIndex + 1) + ' 天原有的结束终点「' + currentEndpoints.destination.name + '」。')
    }

    const wantCopyNext = Boolean(pe.kind === 'hotel' && resolvedTarget.type === 'destination' && pe.copyToNextDayOrigin && pe.dayIndex + 1 < days.length)
    if (wantCopyNext) {
      const nextOrigin = days[pe.dayIndex + 1].routeEndpoints && days[pe.dayIndex + 1].routeEndpoints.origin
      if (nextOrigin) {
        prompts.push('第 ' + (pe.dayIndex + 2) + ' 天已有出发起点「' + nextOrigin.name + '」，确认后将一并替换为「' + name + '」。')
      } else {
        prompts.push('将同时把「' + name + '」设为第 ' + (pe.dayIndex + 2) + ' 天的出发起点（后续两天可各自独立修改）。')
      }
    }

    const place = JSON.parse(JSON.stringify(pe.confirmedPlace))
    const mealValue = pe.kind === 'restaurant' ? (MEAL_OPTIONS[pe.mealIndex] && MEAL_OPTIONS[pe.mealIndex].value || '') : ''
    const buildStopItem = () => {
      const item = {
        name,
        spotId:'',
        kind:pe.kind,
        place,
        period:pe.period || '未定',
        durationMinutes,
        note:pe.note || ''
      }
      if (mealValue) item.meal = mealValue
      if (String(pe.plannedArrival || '').trim()) item.plannedArrival = String(pe.plannedArrival).trim()
      return item
    }
    const buildEndpoint = () => ({name, kind:'hotel', place:JSON.parse(JSON.stringify(place))})

    if (resolvedTarget.type === 'origin' || resolvedTarget.type === 'destination') {
      day.routeEndpoints = day.routeEndpoints || {}
      day.routeEndpoints[resolvedTarget.type] = buildEndpoint()
    } else if (resolvedTarget.type === 'update') {
      day.items[resolvedTarget.index] = buildStopItem()
    } else if (resolvedTarget.type === 'replace') {
      if (!day.items[resolvedTarget.index]) {
        this.setData({'placeEditor.error':'要替换的地点不存在，请重新选择位置'})
        return
      }
      day.items[resolvedTarget.index] = buildStopItem()
    } else {
      const idx = Math.max(0, Math.min(Number(resolvedTarget.index) || 0, day.items.length))
      day.items.splice(idx, 0, buildStopItem())
    }

    if (wantCopyNext) {
      days[pe.dayIndex + 1].routeEndpoints = days[pe.dayIndex + 1].routeEndpoints || {}
      days[pe.dayIndex + 1].routeEndpoints.origin = buildEndpoint()
    }

    if (totalFormLocations(days) > 100) {
      this.setData({'placeEditor.error':'整条行程地点与起终点总数最多 100 个，请先精简后再添加'})
      return
    }

    const commit = () => {
      if (expectedTargetEpoch !== (this.targetEpoch || 0) || expectedDraftRev !== (this.draftRevision || 0)) {
        if (this.data.placeEditor) this.setData({'placeEditor.error':'确认期间草稿已更新，旧位置未写入，请重新确认或重新获取建议。'})
        return
      }
      this.closeRoutePreview()
      this.targetEpoch = (this.targetEpoch || 0) + 1
      this.draftRevision = (this.draftRevision || 0) + 1
      this.applyModalId = (this.applyModalId || 0) + 1
      this.setData({'form.days':days, placeEditor:null, mutationError:''})
    }

    if (prompts.length) {
      const modalId = this.applyModalId = (this.applyModalId || 0) + 1
      wx.showModal({
        title:'确认放入草稿',
        content:prompts.join('\n'),
        confirmText:'确认放入',
        cancelText:'返回修改',
        success:r => {
          if (!r.confirm || this.hidden || this.data.placeEditor !== pe || this.data.saving || pe.targetStale) return
          if (modalId !== this.applyModalId || expectedTargetEpoch !== (this.targetEpoch || 0) || expectedDraftRev !== (this.draftRevision || 0)) {
            if (this.data.placeEditor) {
              this.setData({
                'placeEditor.suggestion':null,
                'placeEditor.selectedTarget':null,
                'placeEditor.error':'确认期间草稿已更新，旧位置已取消放入，请重新确认或重新获取建议。'
              })
            }
            return
          }
          commit()
        }
      })
      return
    }
    commit()
  },

  reinsertSpot(e) {
    if (this.data.saving || this.pendingMutation || !this.data.form) return
    const di = Number(e.currentTarget.dataset.di)
    const from = Number(e.currentTarget.dataset.si)
    const to = Number(e.detail.value)
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    const items = days[di] && days[di].items
    if (!items || from === to || to < 0 || to >= items.length) return
    items.splice(to, 0, items.splice(from, 1)[0])
    this.closeRoutePreview()
    this.setData({'form.days':days})
    this.onDraftStructureChanged()
  },

  // === 当地美食（区域风味参考，非具体门店坐标） ===
  async hydrateTripFoods(trip, offline) {
    const allIds = [...new Set((trip && trip.days || []).flatMap(d => d.localFoodIds || []).filter(Boolean))]
    if (!allIds.length) {
      this.foodDetailsMap = new Map()
      return
    }
    const map = new Map()
    if (offline) {
      for (const id of allIds) {
        const local = POI_BY_ID.get(id)
        map.set(id, local
          ? {id, name:local.name, district:local.district || '', summary:local.summary || '', missing:false}
          : {id, name:'当地风味', district:'', summary:'', missing:false})
      }
      this.foodDetailsMap = map
      this.refreshFoodViews()
      return
    }
    const reqKey = this.foodLoadKey = (this.foodLoadKey || 0) + 1
    try {
      for (let i = 0; i < allIds.length; i += 12) {
        const batch = allIds.slice(i, i + 12)
        const res = await request.call('knowledge.get', {ids:batch})
        if (reqKey !== this.foodLoadKey || this.hidden) return
        for (const item of res.items || []) {
          map.set(item.id, {id:item.id, name:item.name, district:item.district || '', summary:item.summary || '', tip:item.tip || '', missing:false})
        }
        for (const missId of res.missing || []) {
          map.set(missId, {id:missId, name:'资料已更新', district:'', summary:'该美食词条已随资料库更新下线，可从本天移除。', missing:true})
        }
      }
      for (const id of allIds) {
        if (!map.has(id)) map.set(id, {id, name:'资料已更新', district:'', summary:'该美食词条已随资料库更新下线，可从本天移除。', missing:true})
      }
      this.foodDetailsMap = map
      this.refreshFoodViews()
    } catch (_) {
      if (reqKey !== this.foodLoadKey || this.hidden) return
      for (const id of allIds) {
        const local = POI_BY_ID.get(id)
        map.set(id, local
          ? {id, name:local.name, district:local.district || '', summary:local.summary || '', missing:false}
          : {id, name:'风味资料待联网刷新', district:'', summary:'', missing:false})
      }
      this.foodDetailsMap = map
      this.refreshFoodViews()
    }
  },

  buildDayFoodsView(localFoodIds) {
    const map = this.foodDetailsMap || new Map()
    return (localFoodIds || []).map(id => {
      if (map.has(id)) return map.get(id)
      const local = POI_BY_ID.get(id)
      return local
        ? {id, name:local.name, district:local.district || '', summary:local.summary || '', missing:false}
        : {id, name:id, district:'', summary:'', missing:false}
    })
  },

  refreshFoodViews() {
    if (!this.data.trip) return
    const viewDays = (this.data.viewDays || []).map((day, idx) => ({
      ...day,
      localFoods:this.buildDayFoodsView((this.data.trip.days[idx] || {}).localFoodIds)
    }))
    const patch = {viewDays}
    if (this.data.editing && this.data.form) {
      patch.formFoodViews = this.data.form.days.map(d => this.buildDayFoodsView(d.localFoodIds))
    }
    this.setData(patch)
  },

  async openFoodPicker(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline) return
    if (!this.ensureEditingForDay()) return
    const dayIndex = Number(e.currentTarget.dataset.di)
    const day = this.data.form.days[dayIndex]
    if (!day) return
    const districts = inferDayDistricts(day)
    const pickerKey = this.foodPickerKey = (this.foodPickerKey || 0) + 1
    this.setData({
      placeEditor:null,
      foodPicker:{
        dayIndex,
        loading:true,
        error:'',
        districts,
        groups:[],
        selectedIds:[...(day.localFoodIds || [])]
      }
    })
    try {
      const targets = districts.length ? districts : ['']
      const groups = []
      const fetchedIds = []
      for (const d of targets) {
        const query = d ? {district:d, cat:'food', limit:20} : {cat:'food', limit:20}
        const res = await request.call('knowledge.search', query)
        if (pickerKey !== this.foodPickerKey || !this.data.foodPicker) return
        const items = res.items || []
        for (const it of items) {
          fetchedIds.push(it.id)
          if (!this.foodDetailsMap) this.foodDetailsMap = new Map()
          this.foodDetailsMap.set(it.id, {id:it.id, name:it.name, district:it.district || '', summary:it.summary || '', missing:false})
        }
        if (items.length) {
          groups.push({
            district:d || '五邑特色风味',
            items:items.map(it => ({...it, checked:(day.localFoodIds || []).includes(it.id)}))
          })
        }
      }
      if (fetchedIds.length) {
        for (let i = 0; i < fetchedIds.length; i += 12) {
          const detailRes = await request.call('knowledge.get', {ids:fetchedIds.slice(i, i + 12)})
          if (pickerKey !== this.foodPickerKey || !this.data.foodPicker) return
          for (const full of detailRes.items || []) {
            this.foodDetailsMap.set(full.id, {id:full.id, name:full.name, district:full.district || '', summary:full.summary || '', tip:full.tip || '', missing:false})
          }
        }
      }
      this.setData({'foodPicker.groups':groups, 'foodPicker.loading':false})
    } catch (err) {
      if (pickerKey === this.foodPickerKey && this.data.foodPicker) {
        this.setData({'foodPicker.loading':false, 'foodPicker.error':err.message || '当地美食加载失败，请重试'})
      }
    }
  },

  closeFoodPicker() {
    this.foodPickerKey = (this.foodPickerKey || 0) + 1
    if (this.data.foodPicker) this.setData({foodPicker:null})
  },

  toggleFoodOption(e) {
    const fp = this.data.foodPicker
    if (!fp || this.data.saving || !this.data.form) return
    const id = e.currentTarget.dataset.id
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    const current = new Set(days[fp.dayIndex].localFoodIds || [])
    if (current.has(id)) current.delete(id)
    else {
      if (current.size >= 20) {
        wx.showToast({title:'每天最多勾选 20 项当地美食',icon:'none'})
        return
      }
      current.add(id)
    }
    const nextIds = [...current]
    if (nextIds.length) days[fp.dayIndex].localFoodIds = nextIds
    else delete days[fp.dayIndex].localFoodIds
    const groups = fp.groups.map(g => ({
      ...g,
      items:g.items.map(it => ({...it, checked:current.has(it.id)}))
    }))
    this.setData({
      'form.days':days,
      formFoodViews:days.map(d => this.buildDayFoodsView(d.localFoodIds)),
      'foodPicker.selectedIds':nextIds,
      'foodPicker.groups':groups
    })
    this.onDraftFieldChanged()
  },

  removeDayFood(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline) return
    if (!this.ensureEditingForDay()) return
    const di = Number(e.currentTarget.dataset.di)
    const id = e.currentTarget.dataset.id
    const days = JSON.parse(JSON.stringify(this.data.form.days))
    if (!days[di] || !Array.isArray(days[di].localFoodIds)) return
    const next = days[di].localFoodIds.filter(x => x !== id)
    if (next.length) days[di].localFoodIds = next
    else delete days[di].localFoodIds
    this.setData({
      'form.days':days,
      formFoodViews:days.map(d => this.buildDayFoodsView(d.localFoodIds))
    })
    this.onDraftFieldChanged()
  },

  copyFoodKeyword(e) {
    const {name, district} = e.currentTarget.dataset
    const query = [district, name].filter(Boolean).join(' ').trim()
    if (!query) return
    wx.setClipboardData({
      data:query,
      success:() => wx.showToast({title:'已复制检索词',icon:'none'})
    })
  },

  addRestaurantFromFood(e) {
    if (this.hidden || this.data.saving || this.pendingMutation || this.data.offline) return
    if (!this.ensureEditingForDay()) return
    const dayIndex = Number(e.currentTarget.dataset.di)
    const {name, district} = e.currentTarget.dataset
    this._mountPlaceEditor(dayIndex, 'restaurant', {
      district:district || '',
      addressInput:name || ''
    })
  }
}
