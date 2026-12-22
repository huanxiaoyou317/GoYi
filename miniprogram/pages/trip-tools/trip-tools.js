const trips=require('../../services/trips')
Page({
 data:{kind:'bill',title:'行程账单',items:[],loading:false,error:''},
 onLoad(q={}){const packing=q.kind==='packing';this.setData({kind:packing?'packing':'bill',title:packing?'出行必带':'行程账单'});wx.setNavigationBarTitle({title:packing?'出行必带':'行程账单'})},
 onShow(){this.hidden=false;return this.load()},
 onHide(){this.hidden=true;this.version=(this.version||0)+1;this.setData({items:[],loading:false,error:''})},
 onUnload(){this.onHide()},
 async load(){
  if(this.hidden||this.data.loading)return
  const version=this.version=(this.version||0)+1
  this.setData({loading:true,error:'',items:[]})
  try{
   let cursor='',items=[]
   do{
    const result=await trips.list('owned',cursor)
    if(this.hidden||version!==this.version)return
    if(result.offline)throw Error('请联网后读取最新行程，再管理账单和出行清单')
    items=items.concat(result.items||[]);cursor=result.nextCursor
   }while(cursor)
   const unique=Array.from(new Map(items.map(t=>[t.id,t])).values()).map(t=>({id:t.id,name:t.name,city:t.city,startDate:t.startDate,daysCount:(t.days||[]).length}))
   unique.sort((a,b)=>(b.startDate||'').localeCompare(a.startDate||''))
   this.setData({items:unique})
  }catch(e){if(!this.hidden&&version===this.version)this.setData({error:e.message,items:[]})}
  finally{if(!this.hidden&&version===this.version)this.setData({loading:false})}
 },
 open(e){const id=e.currentTarget.dataset.id;if(this.data.items.some(t=>t.id===id))wx.navigateTo({url:'/pages/entries/entries?id='+encodeURIComponent(id)+'&kind='+this.data.kind})},
 create(){wx.navigateTo({url:'/pages/create/create'})}
})
