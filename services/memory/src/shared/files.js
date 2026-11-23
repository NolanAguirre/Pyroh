const crypto = require('crypto')
const fs = require('fs/promises')
const path = require('path')

const writeFileAtomic = async (file, value) => {
  const dir = path.dirname(file)
  await fs.mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.${crypto.randomUUID()}.tmp`)
  try {
    await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}

module.exports = { writeFileAtomic }
