// Keywords are literal, case-insensitive substrings, never executable patterns.
export const matchMcpKeywords = (text, keywords = []) => {
  if (typeof text !== 'string') return []
  return keywords.flatMap(keyword => {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return [...text.matchAll(new RegExp(escaped, 'gi'))].map(match => ({ start: match.index, end: match.index + match[0].length }))
  })
}
