const hash=require('./hash')
const canonical=value=>JSON.stringify(value,(_key,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
module.exports={canonical,digest:data=>hash(canonical(data)),contentHash:({spots,pois})=>hash(canonical({spots,pois}))}
