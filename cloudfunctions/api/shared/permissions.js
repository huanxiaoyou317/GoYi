const { fail } = require('./validation')
const membershipId = (tripId,userId) => require('node:crypto').createHash('sha256').update('membership\0'+tripId+'\0'+userId).digest('hex')
function requireReadable(actor,trip,member) {
  if (!trip || trip.deletedAt !== null || (trip.ownerId !== actor &&
    (!member || !member.active || member.userId !== actor || member.tripId !== trip._id))) fail('NOT_FOUND')
}
function requireOwner(actor,trip) { if (trip.ownerId !== actor) fail('FORBIDDEN') }
function canReadModule(actor,trip,module,member) {
  try { requireReadable(actor,trip,member) } catch (_) { return false }
  return trip.ownerId === actor || (['bills','packing','photos'].includes(module) && trip.sharing[module] === true)
}
function tripView(actor,trip) {
  const owner = actor === trip.ownerId
  const view = { id:trip._id,name:trip.name,city:trip.city,startDate:trip.startDate,days:trip.days,
    version:trip.version,role:owner ? 'owner' : 'viewer',sharing:trip.sharing,
    createdAt:trip.createdAt,updatedAt:trip.updatedAt }
  if (owner) view.note = trip.note
  if (trip.routeSchema) view.routeSchema = trip.routeSchema
  if (owner && trip.planning) view.planning = trip.planning
  if (owner || trip.sharing.bills) view.budgetCents = trip.budgetCents
  return view
}
module.exports = { requireReadable,requireOwner,canReadModule,tripView,membershipId }
