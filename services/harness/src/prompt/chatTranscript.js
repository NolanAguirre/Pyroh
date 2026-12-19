const path = require('node:path')
const config = require('../config')
const { writeJson } = require('../store/jsonFile')
const { storagePath } = require('../store/groups/layout')

// Chat is optional in standalone Harness installations.
let reader
const localReader = () => {
  if (!reader) {
    const { createLocalReferenceReader } = require('../../../chat/lib/localReferences.js')
    reader = createLocalReferenceReader(() => {
      process.stderr.write('Chat reference database connection unavailable\n')
    }).catch(error => {
      reader = null
      throw error
    })
  }
  return reader
}

const chatTranscript = async (reference, preview) => {
  try {
    const store = await localReader()
    const transcript = await store.read(reference, { preview })
    const file = storagePath(config.writeDir, path.resolve(config.writeDir, 'chatgpt', 'transcripts', reference, 'transcript.json'))
    if (!preview) writeJson(file, transcript)
    return file
  } catch {
    return null
  }
}

module.exports = { chatTranscript }
