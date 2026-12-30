/**
 * Whether a reader may read something in Drupal, by asking Drupal as them.
 * What comes back is the cache tag a purge will name it by.
 */
const { drupalPath } = require('./request')

const http = require('http')
const https = require('https')

/** How many questions Drupal gets at once from this process. */
const AT_ONCE = 8

/** How many more may wait, and for how long. The rest are told no. */
const WAITING = 5000
const WAIT_FOR = 30 * 1000

/** What a question gets that Drupal was not asked, as from a busy server. */
const BUSY = { status: 503 }

/** How long an answer for visitors is good, when no purge names it. */
const GOOD_FOR = 60 * 1000

/** How many of those to keep: anyone may ask about anything. */
const KEEP = 5000

/** An internal id's key, but for a revision's, which is another number. */
const ID = /^drupal_internal__(?!vid$|revision_id$)/

/** How long JSON:API's index, with each type's address, is good. */
const INDEX_FOR = 5 * 60 * 1000

/**
 * The cache tag of a JSON:API document's entity: `node:23`. `true` when the
 * document has no internal id to make one from, and null when it is none.
 */
const tagOf = (body) => {
  try {
    const { type, attributes } = JSON.parse(body).data
    const key = Object.keys(attributes || {}).find((name) => ID.test(name))
    if (!key) return true
    return /^\d+$/.test(attributes[key])
      ? `${type.split('--')[0]}:${attributes[key]}`
      : null
  } catch (e) {
    return null
  }
}

/**
 * A `readTag` for the hub: `({ type, id }, { token }) => tag, true or null`. It
 * reads the resource with the reader's token, or as a visitor without one.
 * Visitors may all read the same, so they share an answer until a purge
 * names it, or for a minute. With no Drupal to ask, the answer is null.
 */
function createReader({
  drupalUrl,
  endpoint = '/jsonapi',
  now = Date.now,
  keep = KEEP,
  waiting = WAITING,
  request,
} = {}) {
  const base = `/${endpoint.split('/').filter(Boolean).join('/')}`
  const shared = new Map()
  const queue = []
  let asking = 0
  let expiry

  const get = (path, token) =>
    new Promise((resolve) => {
      const url = drupalPath(drupalUrl, path)
      const send =
        request || (url.protocol === 'https:' ? https.request : http.request)
      const headers = { Accept: 'application/vnd.api+json' }
      if (token) headers.Authorization = `Bearer ${token}`
      const req = send(
        url,
        { method: 'GET', headers, timeout: 10000 },
        (res) => {
          let body = ''
          res.on('data', (chunk) => {
            body += chunk
          })
          res.on('end', () => resolve({ status: res.statusCode, body }))
          res.on('error', () => resolve({}))
        }
      )
      req.on('timeout', () => req.destroy())
      req.on('close', () => resolve({}))
      req.on('error', () => resolve({}))
      req.end()
    })

  /** Refuses what has waited too long, now and when the next one has. */
  const expire = () => {
    clearTimeout(expiry)
    while (queue.length && now() - queue[0].at >= WAIT_FOR)
      queue.shift().resolve(BUSY)
    if (!queue.length) return
    expiry = setTimeout(expire, WAIT_FOR - (now() - queue[0].at))
    if (expiry.unref) expiry.unref()
  }

  const next = () => {
    expire()
    if (asking >= AT_ONCE || !queue.length) return
    asking++
    const { path, token, resolve } = queue.shift()
    get(path, token).then((answer) => {
      asking--
      resolve(answer)
      next()
    })
  }

  const queued = (path, token) =>
    new Promise((resolve) => {
      if (asking >= AT_ONCE && queue.length >= waiting) return resolve(BUSY)
      queue.push({ path, token, resolve, at: now() })
      next()
    })

  const ask = (path, token) =>
    queued(path, token).then(({ status, body }) =>
      status === 200 ? tagOf(body) : status
    )

  /** A visitor's answer, kept as `{ at, tag, answer }`. */
  const asVisitor = (path) => {
    const known = shared.get(path)
    if (known && now() - known.at < GOOD_FOR) return known.answer
    const entry = { at: now(), tag: undefined }
    entry.answer = ask(path).then((tag) => {
      // Too busy is not an answer to keep.
      if (tag === BUSY.status && shared.get(path) === entry) shared.delete(path)
      return (entry.tag = tag)
    })
    // Last again, as the first ones go when there are too many.
    shared.delete(path)
    shared.set(path, entry)
    if (shared.size > keep) shared.delete(shared.keys().next().value)
    return entry.answer
  }

  /** Each type's address, from JSON:API's index: a type can be renamed. */
  let index = { at: 0, paths: null }
  const pathOf = async (type) => {
    if (!index.paths || now() - index.at >= INDEX_FOR) {
      // Not in the queue, which could refuse it: every address waits for it.
      const paths = get(base).then(({ status, body }) => {
        const found = {}
        try {
          const { links } = status === 200 ? JSON.parse(body) : {}
          for (const [name, link] of Object.entries(links || {})) {
            const { pathname } = new URL(link.href || link)
            const at = pathname.indexOf(`${base}/`)
            if (at >= 0) found[name] = pathname.slice(at)
          }
        } catch (e) {
          // No index to read: the usual addresses.
        }
        return found
      })
      index = { at: now(), paths }
    }
    const paths = await index.paths
    return paths[type] || `${base}/${type.replace('--', '/')}`
  }

  const readTag = async ({ type, id }, { token } = {}) => {
    if (!drupalUrl) return null
    const path = `${await pathOf(type)}/${id}`
    let tag = token ? await ask(path, token) : 401
    // A token that has run out reads what a visitor may.
    if (tag === 401) tag = await asVisitor(path)
    return typeof tag === 'string' || tag === true ? tag : null
  }

  /** Forgets what a purge names or may have opened, and what is old. */
  readTag.purged = (tags) => {
    for (const [path, { at, tag }] of shared)
      if (
        !tags.length ||
        typeof tag !== 'string' ||
        tags.includes(tag) ||
        now() - at >= GOOD_FOR
      )
        shared.delete(path)
  }
  return readTag
}

module.exports = { createReader, tagOf }
