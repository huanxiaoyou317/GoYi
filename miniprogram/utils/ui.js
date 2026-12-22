function stopTimer(page){
  if(page.slowTimer){clearTimeout(page.slowTimer);page.slowTimer=null}
}
function startLoading(page,wxObj,allowSlow){
  stopTimer(page)
  if(wxObj&&typeof wxObj.showNavigationBarLoading==='function')wxObj.showNavigationBarLoading()
  if(allowSlow){
    const v=page.loadVersion
    const t=setTimeout(()=>{
      if(!page.hidden&&!page.unloaded&&page.loadVersion===v&&page.data.loading)page.setData({slowLoading:true})
    },350)
    if(t&&typeof t.unref==='function')t.unref()
    page.slowTimer=t
  }
}
function stopLoading(page,wxObj){
  stopTimer(page)
  if(page.data&&page.data.slowLoading)page.setData({slowLoading:false})
  if(wxObj&&typeof wxObj.hideNavigationBarLoading==='function')wxObj.hideNavigationBarLoading()
}
module.exports={startLoading,stopLoading}
