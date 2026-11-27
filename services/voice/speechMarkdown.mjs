export const prepareSpeechMarkdown = text => {
  let inQuote = false

  return text.split(/\r?\n/).map(line => {
    const quote = line.match(/^ {0,3}(?:>[ \t]?)+/)
    const content = quote ? line.slice(quote[0].length) : line
    const prefix = quote && !inQuote && content.trim() ? 'Bullet Point. ' : ''
    inQuote = Boolean(quote) && (inQuote || Boolean(content.trim()))

    const heading = content.match(/^ {0,3}#{1,6}(?:[ \t]+|$)/)
    if (heading) {
      const title = content.slice(heading[0].length).replace(/[ \t]+#+[ \t]*$/, '')
      return `${prefix}Header. ${title}`
    }

    return prefix + content
  }).join('\n')
}
