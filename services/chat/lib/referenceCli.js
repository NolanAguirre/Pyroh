import { createLocalReferenceReader } from './localReferences.js'
import { decodeReference } from './references.js'
import { failure, publicError } from './errors.js'

const main = async () => {
  const references = process.argv.slice(2)
  if (!references.length || references.includes('--help')) {
    console.log('Usage: services/chat/scripts/read-reference <chatgpt_c_...|chatgpt_m_...> [...]')
    console.log('Prints a JSON array of visible transcripts or individual messages with conversation context.')
    console.log('Uses DATABASE_URL, or env-dir/<ENV_USER or USER>/DATABASE_URL with env-dir/default as fallback.')
    console.log('Requires installed service dependencies and database SELECT access. No browser session is used.')
    console.log('Database access can read references across accounts. Deleted accounts, workspaces, chats, and messages are excluded.')
    if (!references.length) process.exitCode = 1
    return
  }
  const invalid = references.find(reference => !decodeReference(reference))
  if (invalid !== undefined) throw failure(400, 'Every argument must be a complete lowercase Chat reference')
  const reader = await createLocalReferenceReader(() => {
    console.error('Chat database connection unavailable')
    process.exitCode = 1
  })
  try {
    const results = []
    for (const referenceId of references) {
      try {
        results.push({ ok: true, ...await reader.read(referenceId) })
      } catch (error) {
        results.push({ ok: false, reference_id: referenceId, error: publicError(error) })
        process.exitCode = 1
      }
    }
    console.log(JSON.stringify(results, null, 2))
  } finally {
    await reader.close()
  }
}

main().catch(error => {
  console.error(publicError(error))
  process.exitCode = 1
})
