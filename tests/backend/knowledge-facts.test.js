const {test}=require('node:test')
const assert=require('node:assert/strict')
const {facts}=require('../../cloudfunctions/api/shared/knowledge-facts')
const source={label:'合成测试来源',url:'https://example.test/source',verifiedOn:'2026-11-29'}
test('fact validation rejects invalid evidence, money, geometry and overlapping opening windows',()=>{
 const cases=[
  {walking:'low',fieldSources:{walking:{...source,verifiedOn:'2026-02-30'}}},
  {walking:'low',fieldSources:{walking:{...source,url:'javascript:invalid'}}},
  {ticket:{priceCents:-1},fieldSources:{ticket:source}},
  {parking:{priceCents:'0'},fieldSources:{parking:source}},
  {location:{lat:0,lng:113,coordinateSystem:'GCJ-02'},fieldSources:{location:source}},
  {openingWindows:[{weekday:1,source,windows:[{start:'09:00',end:'12:00'},{start:'11:00',end:'13:00'}]}],fieldSources:{openingWindows:source}},
  {openingWindows:[{date:'2026-11-29',weekday:1,source,windows:[]}],fieldSources:{openingWindows:source}}
 ]
 for(const value of cases)assert.throws(()=>facts(value),e=>e.safeCode==='INVALID_INPUT')
})
test('empty verified opening windows mean closure and zero price requires explicit field evidence',()=>{
 assert.doesNotThrow(()=>facts({ticket:{priceCents:0},openingWindows:[{weekday:1,source,windows:[]}],fieldSources:{ticket:source,openingWindows:source}}))
 assert.throws(()=>facts({ticket:{priceCents:0}}),e=>e.safeCode==='INVALID_INPUT')
 assert.doesNotThrow(()=>facts({}))
})
test('addresses require evidence and an explicit scope rather than silently declaring an entrance',()=>{
 assert.throws(()=>facts({address:{text:'合成区域地址',scope:'area'}}),e=>e.safeCode==='INVALID_INPUT')
 assert.doesNotThrow(()=>facts({address:{text:'合成区域地址',scope:'area'},fieldSources:{address:source}}))
 assert.throws(()=>facts({address:{text:'合成地址',scope:'unknown'},fieldSources:{address:source}}),e=>e.safeCode==='INVALID_INPUT')
 assert.throws(()=>facts({address:'合成地址',fieldSources:{address:source}}),e=>e.safeCode==='INVALID_INPUT')
})
