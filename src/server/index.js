/**
 * The server half: a WebSocket beside the site, on the Node HTTP server it
 * already runs.
 *
 * `attachSockets(server, options)` answers the server's upgrade requests for
 * `options.path` and returns `contentChanged(tags)`, which tells each open
 * page what Drupal purged of what it shows. `purgeHandler(sockets, { secret })` is the request
 * handler Purge's HTTP purger posts those tags to.
 */
const crypto = require('crypto')
const http = require('http')
const https = require('https')
const { WebSocketServer } = require('ws')
const { createHub } = require('./hub')
const { createDrupal, accountOf } = require('./drupal')
const { createRooms, roomCode, isCode } = require('./rooms')
const { createLive } = require('./live')
const { createReader } = require('./reader')
const { addressOf, drupalPath } = require('./request')

const DEFAULT_PATH = '/_sockets'

/** How long a refused socket has to take its answer. */
const REFUSE_MS = 5000

/** The path of each upgrade listener here, as a server may have several. */
const paths = new WeakMap()

/** The sockets attached last, for the purge endpoint under `nuxt dev`. */
let current = null

/** The account a token belongs to, from Drupal's userinfo, or null. */
const whoIs = (drupalUrl, token, { request } = {}) =>
  new Promise((resolve) => {
    if (!drupalUrl || typeof token !== 'string') return resolve(null)
    if (!/^[\w.-]{20,4096}$/.test(token)) return resolve(null)
    const url = drupalPath(drupalUrl, '/oauth/userinfo')
    const send =
      request || (url.protocol === 'https:' ? https.request : http.request)
    const req = send(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        timeout: 10000,
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          try {
            const data = JSON.parse(body)
            resolve(res.statusCode === 200 && data.sub ? data : null)
          } catch (e) {
            resolve(null)
          }
        })
      }
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
    // Cut off in the middle of its answer, which is no error of the request.
    req.on('close', () => resolve(null))
    req.end()
  })

/** The URL a request asks for, or null: `//` is a path a client may send. */
const urlOf = (req) => {
  try {
    return new URL(req.url, 'http://localhost')
  } catch (e) {
    return null
  }
}

/**
 * Attach to an HTTP server. `handlers` maps channel kinds to handlers (see
 * the hub); `drupalUrl` is where a signed-in visitor's token is checked.
 * `name`, `describe` and `rolesClaim` shape identity (see the hub), and
 * `origins`, a list or `(origin, req) => boolean`, limits where a socket may
 * open from; any, when unset. `readTag({ type, id }, { token, user, client })`
 * answers with the cache tag of a resource this reader may read, `true` when
 * its tag is not known, or null; by default Drupal is asked, at `drupalUrl`
 * and its JSON:API `endpoint`. A reader's token goes there as it is, so use
 * `https:` for a Drupal that is not on this host or a network you trust. `tags` maps other tags to the resource types
 * they change (see the hub). A client's `request`, `{ headers, address }`, is
 * what its socket came with, for a handler to read a cookie from. The limits keep one visitor from holding the
 * server: sockets per address, messages per second per socket, and sign-in
 * checks per minute per socket. `recheckMs` is how often a signed-in socket's
 * token is checked again, so a session that ends elsewhere ends here too; 0
 * is never. `perMessageDeflate` compresses frames, off unless set: a proxy
 * that does not pass the negotiated extension on hands the browser frames it
 * cannot read.
 */
function attachSockets(
  server,
  {
    path = DEFAULT_PATH,
    drupalUrl,
    handlers = {},
    log = () => {},
    whoIs: who = whoIs,
    heartbeatMs = 30000,
    maxPerAddress = 20,
    messagesPerSecond = 20,
    checksPerMinute = 5,
    recheckMs = 5 * 60 * 1000,
    address = addressOf,
    now = Date.now,
    name,
    describe,
    rolesClaim,
    origins,
    perMessageDeflate = false,
    endpoint,
    tags,
    readTag = createReader({ drupalUrl, endpoint }),
  } = {}
) {
  /** Whom each client's bearer token is for, by the last check: `{ user, token }`. */
  const tokens = new WeakMap()
  const readFor = (resource, client) => {
    const { user } = client
    const held = tokens.get(client) || {}
    // A handler may have made the client someone else since.
    const token = user && held.user === user ? held.token : undefined
    return readTag(resource, { token, user, client })
  }
  readFor.purged = readTag.purged
  const hub = createHub({
    handlers,
    log,
    name,
    describe,
    rolesClaim,
    tags,
    readTag: readFor,
    // Pinged once, unanswered, and closed at the ping after.
    silentMs: heartbeatMs * 2,
  })
  /** Whether a socket may open from this origin: any, unless the site says. */
  const allowOrigin = (req) => {
    if (!origins) return true
    const origin = req.headers.origin || ''
    return typeof origins === 'function'
      ? !!origins(origin, req)
      : origins.includes(origin)
  }
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 8 * 1024,
    perMessageDeflate,
  })
  const perAddress = new Map()

  /** A token bucket: `rate` a second, twice that in a burst. */
  const bucket = (rate, per = 1000) => {
    let tokens = rate * 2
    let at = now()
    return () => {
      const t = now()
      tokens = Math.min(rate * 2, tokens + ((t - at) / per) * rate)
      at = t
      if (tokens < 1) return false
      tokens--
      return true
    }
  }

  /** Answers a refused upgrade and closes it, whatever its client does. */
  const refuse = (socket, status) => {
    const timer = setTimeout(() => socket.destroy(), REFUSE_MS)
    if (timer.unref) timer.unref()
    socket.once('close', () => clearTimeout(timer))
    socket.end(`HTTP/1.1 ${status}\r\n\r\n`, () => socket.destroy())
  }

  const onUpgrade = (req, socket, head) => {
    // Node has let go of this socket. An error nobody listens for, such as a
    // reset connection, is thrown and ends the process, on any path.
    socket.on('error', () => {})
    const url = urlOf(req)
    if (!url || url.pathname !== path) {
      // Another listener's, if there is one. Node closes it for nobody else.
      const { pathname } = url || {}
      const unowned = server
        .listeners('upgrade')
        .every((fn) => paths.has(fn) && paths.get(fn) !== pathname)
      if (unowned) socket.destroy()
      return
    }
    if (!allowOrigin(req)) {
      refuse(socket, '403 Forbidden')
      return
    }
    const from = address(req)
    if ((perAddress.get(from) || 0) >= maxPerAddress) {
      refuse(socket, '429 Too Many Requests')
      return
    }
    perAddress.set(from, (perAddress.get(from) || 0) + 1)
    // On the socket, not on the WebSocket: a failed handshake has no WebSocket.
    socket.once('close', () => {
      const left = (perAddress.get(from) || 1) - 1
      if (left > 0) perAddress.set(from, left)
      else perAddress.delete(from)
    })
    wss.handleUpgrade(req, socket, head, (ws) => {
      const sendFn = (data) => ws.readyState === 1 && ws.send(data)
      const request = { headers: req.headers, address: from }
      // The resume token is not in the URL, which access logs keep.
      let client = hub.connect(sendFn, { request })
      const allowMessage = bucket(messagesPerSecond)
      const allowCheck = bucket(checksPerMinute / 2, 60000)
      let dropped = 0
      // The last token Drupal knew and its account: a repeat costs nothing.
      let checked = { token: '', account: null }
      let recheck = null
      // Counts sign-ins: a slow answer to an earlier one is not used.
      let turn = 0
      // Messages that wait while a resume is checked, else null.
      let waiting = null
      let opening = true
      ws.isAlive = true
      ws.on('pong', () => {
        ws.isAlive = true
        if (mine()) hub.alive(client)
      })

      /** The account Drupal has for a token. Any doubt is nobody. */
      const ask = (token) =>
        Promise.resolve()
          .then(() => who(drupalUrl, token))
          .catch((e) => {
            log(`sign-in not checked: ${(e && e.message) || e}`)
            return null
          })

      /** Whether this socket is still the client's: another may resume it. */
      const mine = () => client.send === sendFn

      /**
       * Who this socket is now, checked again after a while. A repeat of the
       * token does not put that off, or it would never be checked again.
       */
      const settle = (token, account) => {
        tokens.set(client, { user: account, token })
        hub.identify(client, account)
        if (token === checked.token && account === checked.account) return
        checked = account ? { token, account } : { token: '', account: null }
        clearTimeout(recheck)
        if (account && recheckMs) recheck = again(token)
      }
      const again = (token) => {
        const held = checked
        const timer = setTimeout(async () => {
          const account = await ask(token)
          if (held !== checked || !mine()) return
          const same =
            JSON.stringify(account) === JSON.stringify(checked.account)
          if (same) recheck = again(token)
          else settle(token, account)
        }, recheckMs)
        if (timer.unref) timer.unref()
        return timer
      }

      /** Calls back with a token's account, at once when there is no need to ask. */
      const check = (token, done) => {
        const at = ++turn
        if (token === '') return done(null)
        if (token === checked.token) return done(checked.account)
        // Past the allowance nobody is asked, and nobody is signed in.
        if (!allowCheck()) return done(null)
        ask(token).then((account) => {
          if (at === turn && ws.readyState === 1 && mine()) done(account)
        })
      }

      /** A message's type and payload, or nothing for what is no message. */
      const parse = (raw) => {
        try {
          const { type, payload } = JSON.parse(raw)
          return { type, payload: payload || {} }
        } catch (e) {
          return {}
        }
      }

      const take = (raw) => {
        if (!mine()) return ws.terminate()
        hub.alive(client)
        if (waiting) return waiting.push(raw)
        const first = opening
        opening = false
        const { type, payload } = parse(raw)
        // The two messages the hub does not take. A sign-in to check:
        if (type === 'auth') {
          const { token = null } = payload
          return check(token, (account) => settle(token, account))
        }
        // And, first of all, whom to go on as: one try for each socket.
        if (first && type === 'resume') {
          const { resume, token = '' } = payload
          waiting = []
          return check(token, (user) => {
            const queued = waiting
            waiting = null
            hub.end(client)
            client = hub.connect(sendFn, { resume, user, request })
            if (token) settle(token, user)
            queued.forEach(take)
          })
        }
        hub.receive(client, raw)
      }

      ws.on('message', (data) => {
        const raw = String(data)
        if (!allowMessage()) {
          // A socket that keeps flooding is closed: policy violation.
          if (++dropped > 50) return ws.close(1008, 'Too many messages')
          // But a sign-out always counts, or the socket stays signed in.
          if (parse(raw).type !== 'auth') return
        }
        take(raw)
      })
      ws.on('close', (code) => {
        clearTimeout(recheck)
        turn++
        // It said goodbye, so it was there until now. 1006 is no goodbye.
        if (code !== 1006 && mine()) hub.alive(client)
        hub.disconnect(client, sendFn)
      })
      ws.on('error', () => {})
    })
  }
  paths.set(onUpgrade, path)
  server.on('upgrade', onUpgrade)

  // A socket that stops answering pings is closed, so its presence goes.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate()
        continue
      }
      ws.isAlive = false
      ws.ping()
    }
  }, heartbeatMs)
  if (heartbeat.unref) heartbeat.unref()

  const sockets = {
    hub,
    path,
    /**
     * Drupal purged these cache tags: each open page hears of its own, and
     * each handler with `onTags` hears them all.
     */
    contentChanged(tags = []) {
      hub.changed(tags)
    },
    /** Stop answering: close every socket and let the server go. */
    close() {
      clearInterval(heartbeat)
      server.off('upgrade', onUpgrade)
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      if (current === sockets) current = null
    },
  }
  server.on('close', sockets.close)
  current = sockets
  log(`sockets on ${path}`)
  return sockets
}

/** Cache tags from a purge's body: comma separated, or one per line. */
const readTags = (body) =>
  String(body || '')
    .split(/[,\s]+/)
    .map((tag) => tag.trim())
    .filter((tag) => /^[\w.:-]{1,255}$/.test(tag))

/** Whether two secrets are one, in the same time whichever way they differ. */
const sameSecret = (given, secret) => {
  const digest = (text) =>
    crypto.createHash('sha256').update(String(text)).digest()
  return crypto.timingSafeEqual(digest(given), digest(secret))
}

/** How much of a purge is read. A longer one is everything. */
const MAX_PURGE = 256 * 1024

/**
 * A request handler for Purge's HTTP purger: `POST` with the shared secret in
 * `X-Druxt-Sockets-Secret` and the invalidated tags as the body. `sockets` is
 * an attached instance, or a function returning one. Tags matching `ignore`
 * (Drupal's bookkeeping: tokens, sessions) are dropped before anyone hears.
 * A purge too long to read, as after a big import, is told as everything.
 */
function purgeHandler(sockets, { secret, ignore } = {}) {
  return (req, res) => {
    const reply = (status) => {
      res.statusCode = status
      res.end()
    }
    if (req.method !== 'POST') return reply(405)
    if (!secret || !sameSecret(req.headers['x-druxt-sockets-secret'], secret))
      return reply(403)
    let body = ''
    req.on('data', (chunk) => {
      if (body.length <= MAX_PURGE) body += chunk
    })
    req.on('end', () => {
      const target = typeof sockets === 'function' ? sockets() : sockets
      if (!target) return reply(503)
      if (body.length > MAX_PURGE) {
        target.contentChanged([])
        return reply(204)
      }
      const tags = readTags(body).filter(
        (tag) => !(ignore && tag.search(ignore) >= 0)
      )
      if (tags.length) target.contentChanged(tags)
      reply(204)
    })
  }
}

const getCurrent = () => current

// Names only: Node reads these for `import { … }` in an ES module.
module.exports = {
  attachSockets,
  purgeHandler,
  readTags,
  whoIs,
  accountOf,
  createDrupal,
  createReader,
  addressOf,
  createRooms,
  roomCode,
  isCode,
  createLive,
  current: getCurrent,
  DEFAULT_PATH,
}
