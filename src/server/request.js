/* global globalThis */
/**
 * What the server half shares about requests: addresses in Drupal, a `fetch`
 * where Node has none, and the address a socket comes from.
 */
const http = require('http')
const https = require('https')

/** An address without the slashes at its end. */
const withoutSlashes = (address) => {
  const text = String(address)
  let end = text.length
  while (text[end - 1] === '/') end -= 1
  return text.slice(0, end)
}

/** A path in Drupal, which may itself be in a folder of its host. */
const drupalPath = (drupalUrl, path) =>
  path.startsWith('/')
    ? new URL(`${withoutSlashes(drupalUrl)}${path}`)
    : new URL(path, drupalUrl)

/** As much of `fetch` as this package uses, for Node 16, which has none. */
const nodeFetch = (url, { method = 'GET', headers, body } = {}) =>
  new Promise((resolve, reject) => {
    const { request } = new URL(url).protocol === 'https:' ? https : http
    const req = request(url, { method, headers, timeout: 10000 }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () =>
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          json: async () => JSON.parse(Buffer.concat(chunks).toString()),
        })
      )
    })
    req.on('timeout', () => req.destroy(new Error('Drupal did not answer.')))
    req.on('error', reject)
    req.end(body)
  })

const defaultFetch = (...args) => (globalThis.fetch || nodeFetch)(...args)

/** Whether an address is on a private network, where a router in front is. */
const isPrivate = (address) => {
  const a = String(address || '')
    .toLowerCase()
    .replace(/^::ffff:/, '')
  if (a.includes(':')) return a === '::1' || /^f[cd]|^fe[89ab]/.test(a)
  const [first, second] = a.split('.').map(Number)
  return (
    first === 10 ||
    first === 127 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 100 && second >= 64 && second <= 127)
  )
}

/**
 * The address a connection comes from. `X-Forwarded-For` counts only when a
 * router on a private network passed the request on. It is read from the end,
 * past the hops inside that network: each router adds the address it saw
 * there, and what comes before is the client's to write.
 */
const addressOf = (req) => {
  const peer = String((req.socket || {}).remoteAddress || '')
  if (!isPrivate(peer)) return peer
  const hops = String((req.headers || {})['x-forwarded-for'] || '')
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean)
    .reverse()
  return hops.find((hop) => !isPrivate(hop)) || hops[0] || peer
}

module.exports = { addressOf, defaultFetch, drupalPath, nodeFetch }
