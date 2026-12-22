const { test } = require('node:test')
const assert = require('node:assert/strict')
const { canReadModule } = require('../../cloudfunctions/api/shared/permissions')
test('each attachment module is independently shared, only with effective viewers', () => {
  const trip = {_id:'t',ownerId:'a',deletedAt:null,sharing:{bills:true,packing:false,photos:false}}
  const member = {tripId:'t',userId:'b',active:true}
  assert.equal(canReadModule('b',trip,'bills',member),true)
  assert.equal(canReadModule('b',trip,'packing',member),false)
  assert.equal(canReadModule('b',trip,'photos',member),false)
  assert.equal(canReadModule('c',trip,'bills',member),false)
  assert.equal(canReadModule('b',trip,'bills',{...member,active:false}),false)
  assert.equal(canReadModule('a',{...trip,deletedAt:1},'bills'),false)
})
