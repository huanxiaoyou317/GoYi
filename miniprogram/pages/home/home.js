const {buildMap}=require('../../utils/footprint-map')
const {overview}=require('../../utils/trip-overview')
const trips=require('../../services/trips')
const cache=require('../../services/cache')
const legacy=require('../../services/legacy')
const user=require('../../services/user')
const request=require('../../services/request')
const ui=require('../../utils/ui')
const {TOPICS}=require('../../data/spot-data')
const taste=require('../../utils/taste')
const sessionOf=()=>typeof user.sessionKey==='function'?user.sessionKey(request):''
function pickNearest(items){
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10)
  return Array.from(new Map(items.map(t=>[t.id,t])).values()).filter(t=>t.startDate>=today)
    .sort((a,b)=>a.startDate.localeCompare(b.startDate)||a.id.localeCompare(b.id)).slice(0,3)
    .map(t=>({...t,daysCount:(t.days||[]).length,until:Math.round((Date.parse(t.startDate+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/86400000)}))
}
Page({
  data:{...buildMap([]),...overview([]),topics:TOPICS,trips:[],loading:false,slowLoading:false,refreshing:false,loaded:false,error:'',taste:'',legacy:[],importOpen:false,importing:false,importError:''},
  onShow(){
    this.hidden=false
    const answers=wx.getStorageSync('quiz_answers'),s=sessionOf()
    if(!s||this.sessionKey&&this.sessionKey!==s){this.sessionKey='';this.setData({...buildMap([]),...overview([]),trips:[],loaded:false})}
    this.setData({taste:answers?taste.tasteTitle(answers.expect):'做个小问卷，让助手更懂你',legacy:legacy.list()})
    return this.refresh()
  },
  onHide(){
    this.hidden=true;this.loadVersion=(this.loadVersion||0)+1;ui.stopLoading(this,wx)
    const s=sessionOf(),clear=!s||this.sessionKey!==s
    if(clear)this.sessionKey=''
    this.setData({loading:false,slowLoading:false,refreshing:false,...(clear?{...buildMap([]),...overview([]),trips:[],loaded:false}:{})})
  },
  onUnload(){this.onHide();this.unloaded=true},
  async refresh(){
    if(this.hidden||this.data.loading)return
    const version=this.loadVersion=(this.loadVersion||0)+1
    const s=sessionOf()
    if(!s)this.sessionKey=''
    let keep=Boolean(this.data.loaded&&s&&this.sessionKey===s)
    if(!keep&&s&&(!this.sessionKey||this.sessionKey===s)){
      const cached=typeof cache.list==='function'?cache.list():[]
      if(cached.length){this.sessionKey=s;this.setData({...buildMap(cached),...overview(cached),trips:pickNearest(cached),loaded:true});keep=true}
    }
    this.setData({loading:true,slowLoading:false,refreshing:keep,error:'',...(keep?{}:{...buildMap([]),...overview([]),trips:[],loaded:false})})
    ui.startLoading(this,wx,!keep)
    try{
      let cursor='',items=[]
      // ponytail: scan existing keyset pages; add a date index/query if accounts grow large.
      do{
        const result=await trips.list('owned',cursor)
        if(version!==this.loadVersion)return
        if(result.offline)throw new Error('暂时无法读取云端行程，请联网后重试')
        items=items.concat(result.items);cursor=result.nextCursor
      }while(cursor)
      this.sessionKey=sessionOf()
      this.setData({...buildMap(items),...overview(items),trips:pickNearest(items),legacy:legacy.list(),loaded:true})
      this.loadMapCoordinates(items,version)
    }catch(e){if(version===this.loadVersion){this.sessionKey='';this.setData({...buildMap([]),...overview([]),trips:[],loaded:false,error:e.message})}}
    finally{if(version===this.loadVersion){ui.stopLoading(this,wx);this.setData({loading:false,refreshing:false})}}
  },
  async loadMapCoordinates(items,version){
    const ids=buildMap(items).mapMissingIds
    if(!ids.length||typeof request.call!=='function')return
    const knowledge=[]
    try{
      for(let i=0;i<ids.length;i+=12){
        const result=await request.call('knowledge.get',{ids:ids.slice(i,i+12)})
        if(this.hidden||version!==this.loadVersion)return
        knowledge.push(...(result.items||[]))
      }
      if(!this.hidden&&version===this.loadVersion)this.setData(buildMap(items,knowledge))
    }catch(_){/* Missing coordinates remain visible; trip records stay usable. */}
  },
  async onPullDownRefresh(){try{await this.refresh()}finally{wx.stopPullDownRefresh()}},
  goTopic(e){wx.setStorageSync('jm_topic',Number(e.currentTarget.dataset.id));wx.switchTab({url:'/pages/explore/explore'})},
  goCreate(){wx.navigateTo({url:'/pages/create/create'})},
  goBlindbox(){wx.navigateTo({url:'/pages/blindbox/blindbox'})},
  goQuiz(){wx.navigateTo({url:'/pages/quiz/quiz'})},
  openTrip(e){wx.navigateTo({url:'/pages/cloud-trip/cloud-trip?id='+e.currentTarget.dataset.id})},
  goImport(){this.setData({importOpen:!this.data.importOpen,legacy:legacy.list(),importError:''})},
  selectImport(e){if(this.data.importing)return;const keys=e.detail.value;this.setData({legacy:this.data.legacy.map(r=>({...r,selected:keys.includes(r.key)}))})},
  importDate(e){if(this.data.importing)return;this.setData({legacy:this.data.legacy.map(r=>r.key===e.currentTarget.dataset.key?{...r,startDate:e.detail.value}:r)})},
  async importSelected(){
    if(this.hidden||this.data.importing)return
    const chosen=this.data.legacy.filter(r=>r.selected&&!r.done)
    if(!chosen.length){this.setData({importError:'请先勾选要导入的旧行程'});return}
    this.setData({importing:true,importError:''})
    try{for(const row of chosen)await legacy.importTrip(row.key,row.startDate);if(this.unloaded)return;this.setData({legacy:legacy.list()});await this.refresh()}
    catch(e){if(!this.unloaded)this.setData({importError:e.message+'。已确认的内容会保留，再次勾选导入可续传。',legacy:legacy.list()})}
    finally{if(!this.unloaded)this.setData({importing:false})}
  }
})
