const crypto = require('node:crypto')
module.exports = value => crypto.createHash('sha256').update(value).digest('hex')
