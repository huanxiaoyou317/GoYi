module.exports=async function charge(tx,userId,now){
  const user=await tx.get('users',userId)||{displayName:'旅行者',createdAt:now()},old=user.aiQuota||{}
  const minute=Math.floor(now()/60000),day=Math.floor((now()+8*3600000)/86400000)
  const minutes=old.minute===minute?old.minutes:0,daily=old.day===day?old.daily:0
  await tx.set('users',userId,{...user,aiQuota:{minute,day,minutes:minutes+1,daily:daily+1}})
}
