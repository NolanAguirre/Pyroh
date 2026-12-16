export const use = {
  kind: 'service',
  action: 'use',
  handle: (store, proof, binding, _, response) => store.withSecret(proof, binding, async secret => {
    if (response.destroyed) throw new Error('credentials_unavailable')
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': secret.length
    })
    // Keep the store buffer alive only until the socket has consumed it.
    await new Promise(resolve => {
      response.once('close', resolve)
      response.end(secret, resolve)
    })
  })
}
