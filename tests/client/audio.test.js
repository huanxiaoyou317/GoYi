const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {GUIDE_SPOTS}=require('../../miniprogram/data/guide-spots')
const assets=require('../../miniprogram/pages/spot/narration-assets')
const hash=data=>crypto.createHash('sha256').update(data).digest('hex')
test('all packaged guide recordings match their narration transcripts and manifest',()=>{
  assert.deepEqual(Object.keys(assets).sort(),GUIDE_SPOTS.map(spot=>spot.id).sort())
  for(const spot of GUIDE_SPOTS){
    const a=assets[spot.id],bytes=fs.readFileSync(path.join(__dirname,'../../miniprogram',a.audioPath))
    assert.ok(a.durationSeconds>20 && a.durationSeconds<90,spot.id)
    assert.equal(bytes.toString('ascii',4,8),'ftyp',spot.id)
    assert.equal(hash(bytes),a.audioSha256,spot.id+' audio changed')
    assert.equal(hash(spot.narration.transcript),a.transcriptSha256,spot.id+' audio needs regeneration')
    assert.ok(spot.works.every(w=>w.sources.some(s=>s.status==='verified' && s.url.startsWith('https://'))))
  }
})


test('narration resources load with the existing spot route from a subpackage and leave a small main package',()=>{
  const root=path.resolve(__dirname,'../../miniprogram')
  const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'))
  const packages=app.subPackages||app.subpackages||[]
  const owner=packages.find(pkg=>pkg.pages.some(page=>pkg.root+'/'+page==='pages/spot/spot'))
  assert.ok(owner,'the existing spot route must be registered in a narration subpackage')
  assert.equal(app.pages.includes('pages/spot/spot'),false)
  assert.ok(app.tabBar.list.every(tab=>app.pages.includes(tab.pagePath)))
  for(const asset of Object.values(assets)){
    assert.ok(asset.audioPath.startsWith('/'+owner.root+'/'),'audio must be inside the page subpackage')
    assert.ok(fs.existsSync(path.join(root,asset.audioPath)))
  }
  let mainBytes=0
  function visit(dir){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,item.name),rel=path.relative(root,file).split(path.sep).join('/')
      if(item.name==='node_modules'||packages.some(pkg=>rel===pkg.root||rel.startsWith(pkg.root+'/')))continue
      if(item.isDirectory())visit(file)
      else mainBytes+=fs.statSync(file).size
    }
  }
  visit(root)
  assert.ok(mainBytes<1.5*1024*1024,'main source/resources exceed 1.5 MiB: '+mainBytes)
})
