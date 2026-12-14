const units = 'one|two|three|four|five|six|seven|eight|nine'
const small = `${units}|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen`
const tens = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety'
const belowHundred = `(?:${small}|(?:${tens})(?:(?:[ \\t]+|-)(?:${units}))?)`
const group = `(?:(?:${units})[ \\t]+hundred(?:[ \\t]+(?:and[ \\t]+)?${belowHundred})?|${belowHundred})`
const scaled = scale => `${group}[ \\t]+${scale}`
const tail = source => `(?:[ \\t]+${source})?`
const finalGroup = `(?:[ \\t]+(?:and[ \\t]+)?${group})?`
const words = `(?:${scaled('billion')}${tail(scaled('million'))}${tail(scaled('thousand'))}${finalGroup}|${scaled('million')}${tail(scaled('thousand'))}${finalGroup}|${scaled('thousand')}${finalGroup}|${group})`
const numberWord = `(?:zero|${small}|${tens}|hundred|thousand|million|billion)`
// Reject a valid prefix of a malformed number, identifier, decimal or path.
const end = `(?![\\p{L}\\p{N}_/\\\\@-]|[.,][\\p{L}\\p{N}]|[ \\t]+(?:and[ \\t]+)?(?:${numberWord}|[0-9]+)\\b|[ \\t]+and[ \\t]*$)`
const pattern = new RegExp(`(?<![\\p{L}\\p{N}_/\\\\@-])harness(?:[ \\t]+|-)(?:[1-9][0-9]*|${words})${end}`, 'giu')
const values = new Map([
  ...'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((word, index) => [word, index + 1]),
  ...'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word, index) => [word, (index + 2) * 10]),
])
const scales = new Map([['thousand', 1000], ['million', 1000000], ['billion', 1000000000]])

export const kanbanReferenceNumber = text => {
  const suffix = text.toLowerCase().replace(/^harness(?:[ \t]+|-)/, '')
  let total = 0
  let current = 0
  if (/^[1-9][0-9]*$/.test(suffix)) total = Number(suffix)
  else {
    for (const word of suffix.split(/[ \t-]+/)) {
      if (values.has(word)) current += values.get(word)
      else if (word === 'hundred') current *= 100
      else if (scales.has(word)) {
        total += current * scales.get(word)
        current = 0
      } else if (word !== 'and') return null
    }
    total += current
  }
  return Number.isInteger(total) && total > 0 && total <= 2147483647 ? total : null
}

export const kanbanReferences = {
  id: 'kanbanReferences',
  label: 'Kanban references',
  description: 'Includes the referenced card or epic and all its children as ticket context.',
  scope: 'message',
  patterns: [pattern],
  accepts: match => kanbanReferenceNumber(match[0]) !== null,
}

export const findKanbanReferences = text => typeof text === 'string'
  ? [...text.matchAll(pattern)].filter(kanbanReferences.accepts).map(match => ({
    referenceNumber: kanbanReferenceNumber(match[0]), start: match.index, end: match.index + match[0].length, text: match[0],
  })) : []
