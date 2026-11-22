const authCallback = (oauth, port) => {
  return async (request, response) => {
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' })
    if (request.get('host') !== `127.0.0.1:${port}`) return response.status(400).type('text').send('Invalid callback host')
    try {
      await oauth.callback(request.query)
      response.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>ChatGPT connected</title><body><h1>Sign-in completed</h1><p>Close this tab and refresh the connection in Harness ChatGPT.</p></body></html>')
    } catch (error) {
      response.status(error.safe ? error.status : 500).type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>ChatGPT sign-in</title><body><h1>Sign-in did not complete</h1><p>Return to Harness ChatGPT and refresh the connection for details, then try again.</p></body></html>')
    }
  }
}

export default authCallback
