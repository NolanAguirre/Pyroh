export const chatIdPaths = {
  id: 'chatIdPaths',
  label: 'ChatGPT transcript paths',
  description: 'Appends the local transcript path for a ChatGPT message or conversation.',
  scope: 'message',
  patterns: [/(?<![\p{L}\p{N}_/\\@-])chatgpt_[cm]_[0-9a-f]{32}(?![\p{L}\p{N}_/\\@-]|\.[\p{L}\p{N}]|\s+(?:\/|[a-zA-Z]:\\))/gu],
}
