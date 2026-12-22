const vision = require('../store/visionStore')

// Only a specific opaque attachment link is browser-accessible. Listing and
// all document operations require an authenticated Vision session.
module.exports = (req, res) => {
  const { workspaceId, id } = req.params
  const { attachment, bytes, inline } = vision.downloadAttachment(workspaceId, id)
  res.set({
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  if (inline) res.type(attachment.mimeType)
  else res.attachment(attachment.name).type('application/octet-stream')
  res.send(bytes)
}
