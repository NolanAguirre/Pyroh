export const ATTACHMENT_FILE_LIMIT = 8 * 1024 * 1024
export const ATTACHMENT_TOTAL_LIMIT = 20 * 1024 * 1024
export const ATTACHMENT_COUNT_LIMIT = 10

const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }
const documentTypes = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  rtf: 'application/rtf',
}
const textExtensions = 'txt md markdown log json jsonl yaml yml xml html htm css scss js mjs cjs jsx ts tsx py rb php java c h cpp hpp cs go rs swift kt kts sh bash zsh sql toml ini cfg conf env r vue svelte tex'.split(' ')
export const ATTACHMENT_ACCEPT = [...Object.keys(imageTypes), ...Object.keys(documentTypes), ...textExtensions].map(extension => `.${extension}`).join(',')

export const attachmentType = filename => {
  const extension = filename.split('.').pop().toLowerCase()
  if (imageTypes[extension]) return { mime: imageTypes[extension], kind: 'image' }
  if (documentTypes[extension]) return { mime: documentTypes[extension], kind: ['csv', 'tsv', 'rtf'].includes(extension) ? 'text' : 'file' }
  if (textExtensions.includes(extension)) return { mime: 'text/plain', kind: 'text' }
  return null
}
