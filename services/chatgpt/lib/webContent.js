import { parentPort, workerData } from 'node:worker_threads'
import { load, loadBuffer } from 'cheerio'
import TurndownService from 'turndown'

const convert = () => {
  const { buffer, contentType, url, raw, contentLimit } = workerData
  const mime = contentType.split(';')[0].trim().toLowerCase()
  const html = ['text/html', 'application/xhtml+xml'].includes(mime)
  const charset = /charset\s*=\s*["']?([^\s;"']+)/i.exec(contentType)?.[1]
  let content
  let format = 'text'
  if (html && !raw) {
    // Parsing never runs scripts or loads page resources.
    const $ = loadBuffer(Buffer.from(buffer), { encoding: { transportLayerEncodingLabel: charset }, baseURI: url })
    let base = url
    try {
      const candidate = new URL($('base[href]').first().attr('href') || url, url)
      if (['http:', 'https:'].includes(candidate.protocol) && !candidate.username && !candidate.password) base = candidate.href
    } catch {}
    $('script, style, noscript, iframe, object, embed, svg, canvas, template, head, nav, footer, form, [hidden], [aria-hidden="true"]').remove()
    $('a[href], img[src]').each((index, element) => {
      const node = $(element)
      const attribute = element.name === 'a' ? 'href' : 'src'
      try {
        const target = new URL(node.attr(attribute), base)
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) node.removeAttr(attribute)
        else node.attr(attribute, target.href)
      } catch {
        node.removeAttr(attribute)
      }
    })
    const main = $('main, [role="main"]').first()
    const article = $('article').first()
    const selected = main.length ? main : article.length ? article : $('body')
    const source = selected.text().trim() ? selected.html() : $('body').html()
    const markdown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
    markdown.remove(['script', 'style'])
    content = markdown.turndown(source || '').trim()
    format = 'markdown'
  } else {
    // HTML defaults to Windows-1252 and honors meta encodings, like a browser.
    const encoding = html && !charset ? loadBuffer(Buffer.from(buffer))._options?.encoding : null
    content = new TextDecoder(charset || encoding?.defaultEncoding || 'utf-8').decode(buffer)
    format = html ? 'html' : 'text'
  }
  if (content.length > contentLimit) throw new Error('Converted content exceeds the 4 Mi character limit. Try raw: true.')
  if (content.includes('\u0000')) throw new Error('The response contains binary data and cannot be returned as text.')
  return { content, format }
}

try {
  parentPort.postMessage(convert())
} catch (error) {
  parentPort.postMessage({ error: error instanceof RangeError ? 'The response declares an unsupported text encoding or is too complex to convert. Try raw: true.' : error.message.slice(0, 300) })
}
