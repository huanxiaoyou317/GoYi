Component({
  properties:{value:{type:String,value:''}},
  data:{lead:'',tail:''},
  observers:{value(value){
    const chars=Array.from(String(value||''))
    // Keep the final three characters together, including punctuation.
    const count=Math.min(3,chars.length)
    this.setData({lead:chars.slice(0,chars.length-count).join(''),tail:chars.slice(-count).join('')})
  }}
})
