const trips=require('../../services/trips')
const entries=require('../../services/entries')
const request=require('../../services/request')
const user=require('../../services/user')
const ui=require('../../utils/ui')
const CATEGORIES=['交通','住宿','美食','门票','购物','其他']
const money=n=>(n/100).toFixed(2)
const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10)
Page({
  data:{kind:'bill',trip:null,items:[],groups:[],categories:CATEGORIES,loading:true,slowLoading:false,refreshing:false,error:'',saving:false,pendingPackingId:'',offline:false,form:null},
  onLoad(q={}){this.tripId=q.id;const kind=q.kind==='packing'?'packing':'bill';this.setData({kind});wx.setNavigationBarTitle({title:kind==='packing'?'出行必带':'行程账单'})},
  onShow(){
    this.hidden=false
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    if(request.isClearing()||request.isStale()||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.setData({items:[],groups:[],summary:null,trip:null})}
    return this.load()
  },
  onHide(){
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    const s=typeof user.sessionKey==='function'?user.sessionKey(request):''
    const clear=this.data.kind==='bill'||(this.data.trip&&this.data.trip.role!=='owner')||request.isClearing()||request.isStale()||Boolean(this.sessionKey&&this.sessionKey!==s)
    if(clear)this.sessionKey=''
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{items:[],groups:[],summary:null,trip:null}:{})})
  },
  onUnload(){this.onHide();this.unloaded=true},
  async load(){
    if(this.hidden)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const keep=Boolean(this.data.trip)
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:''})
    ui.startLoading(this,wx,!keep)
    try {
      const result=await trips.get(this.tripId),trip=result.trip
      if(version!==this.loadVersion)return
      const list=await entries.list(this.data.kind,trip)
      if(version!==this.loadVersion)return
      if(this.data.kind==='packing'){
        const actor=user.current()
        this.foldKey=actor&&!actor.clearing?'gx_packing_fold_'+actor.id+'_'+(actor.epoch||0)+'_'+this.tripId:null
        try{const saved=this.foldKey&&wx.getStorageSync(this.foldKey);this.collapsed=Array.isArray(saved)?saved:[]}catch(_){this.collapsed=this.collapsed||[]}
      }
      const items=list.items.map(x=>({...x,amount:x.amountCents?money(x.amountCents):''}))
      items.sort(this.data.kind==='bill'?(a,b)=>b.date.localeCompare(a.date)||b.createdAt-a.createdAt:(a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id))
      const groups=[]
      for(const item of items){let g=groups.find(g=>g.name===item.group);if(!g){g={name:item.group,items:[],collapsed:(this.collapsed||[]).includes(item.group)};groups.push(g)}g.items.push(item)}
      const summary=list.summary
      this.sessionKey=typeof user.sessionKey==='function'?user.sessionKey(request):''
      this.setData({trip,items,groups,groupNames:groups.map(g=>g.name),summary,total:money(summary.totalCents||0),budget:money(trip.budgetCents||0),remaining:money((trip.budgetCents||0)-(summary.totalCents||0)),categoryTotals:trip.budgetCents>0?CATEGORIES.map(name=>({name,amount:money((summary.categories||{})[name]||0)})):[],offline:result.offline||list.offline})
      wx.setNavigationBarTitle({title:this.data.kind==='bill'?'行程账单':'出行必带'})
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.setData({trip:null,items:[],groups:[],summary:null,error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})}}
  },
  writable(){return !this.hidden&&!this.data.form&&this.data.trip && this.data.trip.role==='owner'&&!this.data.offline&&!this.data.saving&&!this.data.refreshing&&!this.pending},
  add(){if(!this.writable())return;this.editing=null;this.creationId=null;this.setData({conflict:false,form:this.data.kind==='bill'?{category:'其他',amount:'',date:today(),note:''}:{group:'其他',name:'',checked:false},formError:''})},
  edit(e){if(!this.writable())return;this.creationId=null;this.editing=this.data.items.find(x=>x.id===e.currentTarget.dataset.id);this.setData({conflict:false,form:{...this.editing},formError:''})},
  field(e){if(this.data.saving)return;const field=e.currentTarget.dataset.field;this.setData({['form.'+field]:field==='category'?CATEGORIES[Number(e.detail.value)]:e.detail.value})},
  chooseGroup(e){if(!this.hidden&&!this.data.saving&&this.data.form)this.setData({'form.group':this.data.groupNames[Number(e.detail.value)]})},
  cancel(){if(this.data.saving)return;if(this.pending){wx.showToast({title:'保存结果待确认，请先重试保存',icon:'none'});return}this.creationId=null;this.setData({form:null,formError:'',conflict:false})},
  async save(){
    if(this.hidden || this.data.saving || !this.data.form || !this.data.trip || this.data.trip.role!=='owner' || this.data.offline)return
    if(this.data.conflict)return this.reviewConflict()
    try {
      if(this.pending && !['create','update'].includes(this.pending.op))return
      const f=this.data.form
      const entry=this.data.kind==='bill'?{category:f.category,amountCents:entries.cents(f.amount),date:f.date,note:f.note}:{group:f.group,name:f.name,checked:f.checked}
      if(!this.pending || JSON.stringify(this.pending.data.entry)!==JSON.stringify(entry)){
        const id=request.newRequestId()
        if(!this.editing && !this.creationId)this.creationId=id
        this.pending={op:this.editing?'update':'create',id,data:this.editing?{id:this.editing.id,expectedVersion:this.editing.version,entry}:{tripId:this.tripId,draftId:this.creationId,entry}}
      }
      await this.submit()
    }catch(e){if(!this.unloaded)this.setData({formError:e.message})}
  },
  async submit(){
    if(this.hidden||this.data.saving||!this.pending)return
    this.loadVersion=(this.loadVersion||0)+1
    const operation=this.pending,version=this.loadVersion
    this.setData({saving:true,formError:'',pendingPackingId:operation.fastPacking?operation.data.id:''})
    try{
      const result=await entries.write(this.data.kind,operation.op,operation.data,operation.id)
      this.pending=null;this.creationId=null
      if(this.unloaded)return
      if(this.hidden||version!==this.loadVersion){this.setData({pendingPackingId:''});return}
      if(this.applyMutation(operation,result)){
        this.setData({form:null,conflict:false,pendingPackingId:''})
        this.editing=null
        return
      }
      // Older or incomplete server responses require one authoritative refresh.
      this.setData({form:null,conflict:false,pendingPackingId:''});await this.load()
    }
    catch(e){if(this.unloaded)return;if(e.code==='CONFLICT')this.setData({conflict:true});if(!e.uncertain)this.pending=null;this.setData({pendingPackingId:this.pending?.fastPacking?this.pending.data.id:'',formError:e.message+(e.uncertain?'。保存结果未确认，请重试；修改草稿后会提交新内容。':'' )});if(['CONFLICT','NOT_FOUND','FORBIDDEN','UNAUTHENTICATED','DATA_CLEARING','DATA_CLEARED'].includes(e.code))await this.load()}
    finally{if(!this.unloaded)this.setData({saving:false})}
  },
  renderItems(rows){
    const items=rows.map(item=>({...item,amount:this.data.kind==='bill'?money(item.amountCents):''}))
    items.sort(this.data.kind==='bill'?(a,b)=>b.date.localeCompare(a.date)||b.createdAt-a.createdAt:(a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id))
    const groups=[]
    for(const item of items){let group=groups.find(g=>g.name===item.group);if(!group){group={name:item.group,items:[],collapsed:(this.collapsed||[]).includes(item.group)};groups.push(group)}group.items.push(item)}
    const summary={count:items.length,totalCents:0,categories:{},checked:0}
    for(const item of items){if(this.data.kind==='bill'){summary.totalCents+=item.amountCents;summary.categories[item.category]=(summary.categories[item.category]||0)+item.amountCents}else if(item.checked)summary.checked++}
    const budget=this.data.trip?.budgetCents||0
    this.setData({items,groups,groupNames:groups.map(g=>g.name),summary,total:money(summary.totalCents),budget:money(budget),remaining:money(budget-summary.totalCents),categoryTotals:budget>0?CATEGORIES.map(name=>({name,amount:money(summary.categories[name]||0)})):[]})
  },
  validResult(row){
    return row&&typeof row.id==='string'&&row.tripId===this.tripId&&Number.isInteger(row.version)&&row.version>0&&(this.data.kind==='bill'?Number.isInteger(row.amountCents)&&row.amountCents>0&&CATEGORIES.includes(row.category)&&typeof row.date==='string':typeof row.checked==='boolean'&&typeof row.group==='string'&&typeof row.name==='string')
  },
  applyMutation(operation,result){
    if(!result)return false
    if(operation.op==='delete'){
      if(result.deleted!==true||result.id!==operation.data.id)return false
      this.renderItems(this.data.items.filter(item=>item.id!==result.id));return true
    }
    if(!this.validResult(result)||operation.op==='update'&&result.id!==operation.data.id)return false
    const old=this.data.items.find(item=>item.id===result.id)
    if(old&&old.version>result.version)return false
    this.renderItems([...this.data.items.filter(item=>item.id!==result.id),{...old,...result}]);return true
  },
  async reviewConflict(){
    if(this.data.saving || this.data.loading || !this.data.trip || this.data.trip.role!=='owner' || this.data.offline)return
    let latest
    const version=this.loadVersion
    if(this.editing)latest=this.data.items.find(x=>x.id===this.editing.id)
    else if(this.creationId){
      this.setData({saving:true})
      try{latest=await entries.created(this.data.kind,this.tripId,this.creationId)}
      catch(e){if(!this.unloaded)this.setData({formError:e.message});return}
      finally{if(!this.unloaded)this.setData({saving:false})}
    }
    if(this.hidden || version!==this.loadVersion)return
    if(!latest){this.setData({formError:'此记录已删除或不可访问，请取消编辑'});return}
    const detail=this.data.kind==='bill'?latest.category+' '+money(latest.amountCents)+' 元 '+latest.date+' '+latest.note:latest.group+' / '+latest.name+' '+(latest.checked?'已带':'未带')
    wx.showModal({title:'核对最新记录',content:detail+'。确认后将用当前草稿替换这条记录。',confirmText:'使用草稿',success:r=>{if(r.confirm&&!this.hidden&&this.data.trip&&this.data.form){this.editing=latest;this.setData({conflict:false});this.save()}}})
  },
  retry(){if(this.data.form)return this.save();if(this.pending&&!this.data.saving)return this.submit()},
  toggle(e){
    if(this.hidden||this.data.saving)return
    if(this.pending?.fastPacking&&this.pending.data.id===e.currentTarget.dataset.id)return this.submit()
    if(!this.writable())return
    const item=this.data.items.find(x=>x.id===e.currentTarget.dataset.id)
    if(!item)return
    this.pending={fastPacking:true,op:'update',id:request.newRequestId(),data:{id:item.id,expectedVersion:item.version,entry:{group:item.group,name:item.name,checked:!item.checked}}}
    return this.submit()
  },
  remove(e){
    if(!this.writable())return
    const item=this.data.items.find(x=>x.id===e.currentTarget.dataset.id)
    wx.showModal({title:'删除记录',content:'确定删除这条记录？',success:r=>{if(!r.confirm||!this.writable())return;this.pending={op:'delete',id:request.newRequestId(),data:{id:item.id,expectedVersion:item.version}};this.submit()}})
  },
  async useTemplate(){
    if(!this.writable())return
    const version=this.loadVersion=(this.loadVersion||0)+1
    this.setData({saving:true,formError:''})
    try{
      const rows=await entries.template(this.data.trip)
      if(this.unloaded||this.hidden||version!==this.loadVersion)return
      if(Array.isArray(rows)&&rows.every(row=>this.validResult(row))){
        const merged=new Map(this.data.items.map(item=>[item.id,item]))
        for(const row of rows){const old=merged.get(row.id);if(!old||row.version>=old.version)merged.set(row.id,{...old,...row})}
        this.renderItems([...merged.values()])
      }else await this.load()
    }catch(e){if(this.unloaded||this.hidden||version!==this.loadVersion)return;this.setData({formError:e.message+'，可再次点击模板继续导入'});await this.load()}
    finally{if(!this.unloaded)this.setData({saving:false})}
  },
  collapse(e){
    if(this.hidden)return
    const name=e.currentTarget.dataset.name,collapsed=new Set(this.collapsed||[])
    if(collapsed.has(name))collapsed.delete(name);else collapsed.add(name)
    this.collapsed=[...collapsed]
    try{if(this.foldKey)wx.setStorageSync(this.foldKey,this.collapsed)}catch(_){}
    this.setData({groups:this.data.groups.map(g=>({...g,collapsed:collapsed.has(g.name)}))})
  }
})
