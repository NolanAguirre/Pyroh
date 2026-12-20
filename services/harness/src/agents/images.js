// Resolved image payloads belong only in provider requests, never prompt records.
const imageMetadata = (images = []) => images.map(({ id, sessionId, name, mimeType, size }) => ({
  id, sessionId, name, mimeType, size,
}))

const assertProviderImages = (provider, images) => {
  if (provider === 'google' && images?.length) {
    throw Object.assign(new Error('Google via Antigravity CLI does not support image attachments'), {
      status: 400, code: 'PROVIDER_IMAGES_UNSUPPORTED',
    })
  }
}

module.exports = { imageMetadata, assertProviderImages }
