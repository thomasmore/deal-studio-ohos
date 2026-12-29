'use strict'

const inputURL = '**/api/player/input'

// Delay delivery, not execution: the normal HTTP server and VM still produce the frame.
async function withHeldResponse(page, url, matches, exercise, ready = () => true) {
  const held = Promise.withResolvers(), resume = Promise.withResolvers()
  const deliveries = []
  const deliver = async route => {
    const response = await route.fetch()
    if (await ready(response)) {
      held.resolve()
      await resume.promise
    }
    await route.fulfill({response})
  }
  const handler = route => {
    if (!matches(route.request())) return route.fallback()
    const delivery = deliver(route)
    deliveries.push(delivery)
    return delivery
  }
  const waitForHold = async () => {
    let timer
    try {
      await Promise.race([held.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`No matching response to hold: ${url}`)), 10000)
      })])
    } finally { clearTimeout(timer) }
  }
  await page.route(url, handler)
  try { await exercise(waitForHold, resume.resolve) }
  finally {
    resume.resolve()
    await Promise.all(deliveries)
    await page.unroute(url, handler)
  }
}

function recordInputs(page) {
  const inputs = []
  const record = req => {
    if (req.url().endsWith('/api/player/input')) {
      const {key, value} = req.postDataJSON()
      if (key !== undefined) inputs.push(value)
    }
  }
  page.on('request', record)
  return {inputs, stop: () => page.off('request', record)}
}

module.exports = {inputURL, recordInputs, withHeldResponse}
