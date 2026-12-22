const request=require('./request')
const user=require('./user')
async function call(action,data,id){await user.me();return request.call(action,data,id)}
module.exports={call}
