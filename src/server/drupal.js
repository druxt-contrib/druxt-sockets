/**
 * The hub's side of Drupal: its own account, through Simple OAuth's
 * `client_credentials` grant, for JSON:API reads and writes as the site;
 * and whose a visitor's bearer token is, with the roles Drupal proves for it.
 * Everything takes a `fetch`, Node's own by default, so a test needs no
 * server.
 */
const { defaultFetch, drupalPath } = require('./request')

const JSON_API = 'application/vnd.api+json'

/** A bearer token as Simple OAuth issues them, or nothing worth asking about. */
const BEARER = /^[\w.-]{20,4096}$/

/** The first error Drupal gives, as an Error. */
const failure = async (res) => {
  const body = await res.json().catch(() => ({}))
  const first = (body.errors || [])[0] || {}
  return new Error(
    first.detail || first.title || `Drupal answered ${res.status}`
  )
}

/**
 * A client that speaks to Drupal as the hub's own consumer. The token is
 * kept until shortly before it expires, and fetched again, once, when Drupal
 * answers 401: a database put back from a snapshot has forgotten it.
 *
 * @param {object} options
 * @param {string} options.drupalUrl Drupal's origin. The secret and the token go
 *   there as they are, so use `https:` for a Drupal that is not on this host or
 *   a network you trust.
 * @param {string} options.clientId The consumer's client id.
 * @param {string} options.clientSecret Its secret.
 * @param {string} [options.scope] The scope to ask for, `hub` by default.
 * @param {Function} [options.fetch] A fetch, Node's own by default.
 * @param {Function} [options.now] A clock, for tests.
 * @returns {{token: Function, get: Function, post: Function, patch: Function, delete: Function}}
 */
function createDrupal({
  drupalUrl,
  clientId,
  clientSecret,
  scope = 'hub',
  fetch: request = defaultFetch,
  now = Date.now,
} = {}) {
  if (!drupalUrl || !clientId || !clientSecret)
    throw new TypeError(
      'createDrupal needs drupalUrl, clientId and clientSecret'
    )
  let cached = { token: '', until: 0 }

  const token = async () => {
    if (cached.token && now() < cached.until - 30000) return cached.token
    const res = await request(drupalPath(drupalUrl, '/oauth/token'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope,
      }).toString(),
    })
    if (!res.ok) throw await failure(res)
    const body = await res.json()
    cached = {
      token: body.access_token,
      until: now() + (body.expires_in || 300) * 1000,
    }
    return cached.token
  }

  const send = async (method, path, document) =>
    request(drupalPath(drupalUrl, path), {
      method,
      headers: {
        Authorization: `Bearer ${await token()}`,
        Accept: JSON_API,
        ...(document ? { 'Content-Type': JSON_API } : {}),
      },
      body: document ? JSON.stringify(document) : undefined,
    })

  const call = async (method, path, document) => {
    let res = await send(method, path, document)
    if (res.status === 401) {
      cached = { token: '', until: 0 }
      res = await send(method, path, document)
    }
    if (!res.ok) throw await failure(res)
    return res.status === 204 ? {} : res.json()
  }

  return {
    token,
    get: (path) => call('GET', path),
    post: (path, document) => call('POST', path, document),
    patch: (path, document) => call('PATCH', path, document),
    delete: (path) => call('DELETE', path),
  }
}

/**
 * The account a bearer token belongs to, with the roles Drupal proves for
 * it. Simple OAuth's userinfo says the token is live and names the account;
 * its debug route, which answers only a token whose account may
 * `debug simple_oauth tokens`, says which roles it acts with. A token's own
 * scope claim is what the client asked for, not what the account has, so the
 * roles come from the debug route or not at all. The answer has the shape
 * `attachSockets`'s `whoIs` returns, so it can stand in for it.
 *
 * @param {string} drupalUrl Drupal's origin.
 * @param {string} bearer The token.
 * @param {object} [options] `fetch`, Node's own by default.
 * @returns {Promise<object|null>} The userinfo with `roles`, or null.
 */
async function accountOf(
  drupalUrl,
  bearer,
  { fetch: request = defaultFetch } = {}
) {
  if (!drupalUrl || typeof bearer !== 'string' || !BEARER.test(bearer))
    return null
  const headers = {
    Authorization: `Bearer ${bearer}`,
    Accept: 'application/json',
  }
  const info = await request(drupalPath(drupalUrl, '/oauth/userinfo'), {
    headers,
  }).catch(() => null)
  if (!info || !info.ok) return null
  const account = await info.json().catch(() => null)
  if (!account || !account.sub) return null
  const debug = await request(drupalPath(drupalUrl, '/oauth/debug'), {
    headers,
  }).catch(() => null)
  const body = debug && debug.ok ? await debug.json().catch(() => ({})) : {}
  const roles = Array.isArray(body.roles)
    ? body.roles.filter((r) => typeof r === 'string')
    : []
  return { ...account, roles }
}

module.exports = { createDrupal, accountOf, JSON_API }
