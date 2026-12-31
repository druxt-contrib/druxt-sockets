/**
 * The hub: who is connected, which channels each one is in, and the messages
 * between them. No sockets here, only `send` functions, so the hub runs under
 * a unit test the same as under a server.
 *
 * Every message is `{ type, channel, payload }`. A client joins channels,
 * named `kind:key` (`page:/en/recipes/x`, `room:ABCD`), and a handler a site
 * registers for a kind decides what its channels do. `page:` channels are
 * built in: they carry presence. State lives in one process.
 */
const crypto = require('crypto')

/** How long a dropped client's identity waits for it to come back. */
const RESUME_MS = 60 * 1000

/** Channels one client may be in at once. */
const MAX_CHANNELS = 30

/** Tags of what one client may read, and how much it may ask in a minute. */
const MAX_READS = 500
const MAX_ASKS = 600

/** Resources in one `shows` message. */
const MAX_SHOWS = 50

/** Messages held while a channel's join is checked. */
const MAX_HELD = 20

/** How late a page may say what it shows, and still hear of a purge before it. */
const LATE_MS = 10 * 1000

/** How long a socket may be dead before its server closes it. */
const SILENT_MS = 60 * 1000

/** A resource type, `node--article`, and a UUID. */
const RESOURCE = /^\w{1,64}--\w{1,64}$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * A tag that changes listings, as the browser's `refresh.js` has it. The
 * page hears `LIST` for any of them: what kind of content changed is not
 * said, as nothing says who may read it.
 */
const LISTS =
  /(_list(:|$))|^config:(system\.menu|views\.view)\.|^menu_link_content/
const LIST = '_list'

/** An activity: a short lowercase word, such as `editing`. */
const ACTIVITY = /^[a-z][a-z-]{0,30}$/

/** Drupal's name for an account: its username, else its display name. */
const drupalName = (user) =>
  user ? user.preferred_username || user.name || null : null

/** By default an anonymous viewer sees no signed-in name and no roles. */
const describeDefault = (person, viewer) =>
  viewer.signedIn || !person.signedIn
    ? person
    : { ...person, name: null, roles: [] }

const token = () => crypto.randomBytes(16).toString('hex')

/** Whether two accounts are one: by `sub`, or by all they say without one. */
const sameAccount = (a, b) =>
  a.sub === undefined && b.sub === undefined
    ? JSON.stringify(a) === JSON.stringify(b)
    : String(a.sub) === String(b.sub)

/**
 * A channel name: a kind, a colon, and a safe key. A page's is its path, where
 * one letter can take nine characters.
 */
const CHANNEL = /^[a-z][a-z-]{0,30}:[\w/.%-]{1,1000}$/

/**
 * Checks a message from a client. Anything else is dropped, never trusted.
 *
 * @returns {object|null} The message, or null when it is not one.
 */
function readMessage(raw) {
  if (typeof raw !== 'string' || raw.length > 8 * 1024) return null
  let message
  try {
    message = JSON.parse(raw)
  } catch (e) {
    return null
  }
  if (!message || typeof message !== 'object' || Array.isArray(message))
    return null
  const { type, channel, payload } = message
  if (
    typeof type !== 'string' ||
    !/^[a-z][a-z-]{0,30}(:[a-z-]{1,30})?$/.test(type)
  )
    return null
  if (
    channel !== undefined &&
    (typeof channel !== 'string' || !CHANNEL.test(channel))
  )
    return null
  if (
    payload !== undefined &&
    (typeof payload !== 'object' || payload === null || Array.isArray(payload))
  )
    return null
  return { type, channel, payload: payload || {} }
}

/**
 * The hub. `handlers` maps a channel kind (`room`, `game`) to an object with
 * any of `authorize(hub, channel, client, payload)`, which answers whether
 * a client may join, with what it sent, before it is a member;
 * `join(hub, channel, client, payload)`, `leave(hub, channel, client)`,
 * `resume(hub, channel, client)` and
 * `message(hub, channel, client, type, payload)`, `onTags(hub, tags)` for the
 * cache tags Drupal purges, and `presence: true` for the hub to tell its
 * channels who is there, as it does for `page`.
 * `retain`, `true` or a list of types, keeps the latest broadcast of each on
 * a channel for whoever joins next, until the channel empties. A channel
 * of any other kind than these and `page` is refused.
 *
 * A client says which resources it shows with a `shows` message, and
 * `readTag(resource, client)` answers with the cache tag of one it may read,
 * `true` when it may read one whose tag is not known, or null. A purge is
 * told to a client in those resources and no others. Without a `readTag` no
 * entity's change is told to anyone. `tags` maps a tag to the resource types
 * it changes: `{ 'shop:stock': ['node--product'] }`. It also stands for the
 * tags that start with it and a colon.
 *
 * What is sent to a socket that has died is lost, and nothing says so. The hub
 * counts a client as there until it was last heard: by a message, or when the
 * server calls `alive(client)`. `silentMs` is the longest a dead socket stays
 * open.
 */
function createHub({
  handlers = {},
  now = Date.now,
  rand = Math.random,
  log = () => {},
  name = drupalName,
  describe = describeDefault,
  rolesClaim = 'roles',
  readTag = () => null,
  tags: mapped = {},
  silentMs = SILENT_MS,
} = {}) {
  /** How long a purge is remembered: for one dead, then away, then late. */
  const purgedMs = silentMs + RESUME_MS + LATE_MS
  /** Live and resumable clients, by id. */
  const clients = new Map()
  /** Channel name to the ids in it. */
  const channels = new Map()
  /** Channel name to the latest message of each retained type, as sent. */
  const retained = new Map()
  /** Purged tag, or resource type it maps to, to when. */
  const purges = new Map()
  /** When a purge last named nothing, which is everything. */
  let purgedAll = 0

  /** A channel's handler: the site's own, not what every object has. */
  const handlerOf = (channel) => {
    const k = kind(channel)
    return Object.prototype.hasOwnProperty.call(handlers, k)
      ? handlers[k]
      : undefined
  }

  /** The resource types that a purge's tags are mapped to. */
  const typesOf = (tags) => {
    const types = new Set()
    for (const [key, list] of Object.entries(mapped || {}))
      if (tags.some((tag) => tag === key || tag.startsWith(`${key}:`)))
        list.forEach((type) => types.add(type))
    return types
  }

  const members = (channel) =>
    [...(channels.get(channel) || [])]
      .map((id) => clients.get(id))
      .filter(Boolean)

  const send = (client, type, channel, payload) => {
    if (client && client.send)
      client.send(JSON.stringify({ type, channel, payload }))
  }

  /** Whether a channel's kind keeps the latest message of this type. */
  const retains = (channel, type) => {
    const retain = (handlerOf(channel) || {}).retain
    return retain === true || (Array.isArray(retain) && retain.includes(type))
  }

  /** To everyone in a channel, but `except`: the sender, in a handler. */
  const broadcast = (channel, type, payload, except) => {
    // First, as a payload that cannot be sent throws here.
    const message = JSON.stringify({ type, channel, payload })
    if (channels.has(channel) && retains(channel, type)) {
      if (!retained.has(channel)) retained.set(channel, new Map())
      retained.get(channel).set(type, message)
    }
    for (const client of members(channel)) {
      if (client !== except && client.send) client.send(message)
    }
  }

  /** A broadcast the sender does not hear: the usual answer to a message. */
  const broadcastOthers = (channel, type, payload, sender) => {
    if (!sender) throw new TypeError('broadcastOthers needs the sender')
    broadcast(channel, type, payload, sender)
  }

  /**
   * Who is in a channel, in full: what handlers see. An account with several
   * sockets there, such as two tabs, is one person: `viewer`'s own, to the
   * viewer, and doing what any of them does.
   */
  const presence = (channel, viewer) => {
    const people = new Map()
    for (const client of members(channel)) {
      if (!client.send) continue
      const sub = client.signedIn ? client.user.sub : undefined
      const key = sub === undefined ? client : String(sub)
      const same = people.get(key)
      const activity = client.activity[channel] || ''
      if (!same)
        people.set(key, {
          id: client.id,
          name: client.name,
          signedIn: client.signedIn,
          roles: client.roles,
          activity,
        })
      else {
        same.activity = same.activity || activity
        if (client === viewer) same.id = client.id
      }
    }
    return [...people.values()]
  }

  /** Pages, and the kinds whose handler sets `presence: true`. */
  const announce = (channel) => {
    if (kind(channel) !== 'page' && !(handlerOf(channel) || {}).presence) return
    for (const viewer of members(channel))
      send(viewer, 'presence', channel, {
        people: presence(channel, viewer)
          .map((p) => describe(p, viewer))
          .filter(Boolean),
      })
  }

  const kind = (channel) => channel.split(':')[0]

  /** Run a handler's hook; a throw or a rejection is logged, not fatal. */
  const call = (name, channel, client, ...args) => {
    const handler = handlerOf(channel)
    if (!handler || !handler[name]) return
    const failed = (e) => {
      log(`${kind(channel)} ${name} failed: ${(e && e.message) || e}`)
      send(client, 'error', channel, { message: 'That failed.' })
    }
    try {
      const result = handler[name](api, channel, client, ...args)
      if (result && typeof result.then === 'function') result.then(null, failed)
    } catch (e) {
      failed(e)
    }
  }

  /**
   * Whether the handler admits a client, from what it sent with its join. A
   * refusal or a failure is told to the client.
   */
  const authorized = (handler, client, channel, payload) =>
    Promise.resolve()
      .then(() => handler.authorize(api, channel, client, payload))
      .then(
        (ok) => {
          if (!ok) send(client, 'error', channel, { message: 'Not allowed.' })
          return !!ok
        },
        (e) => {
          log(`${kind(channel)} authorize failed: ${(e && e.message) || e}`)
          send(client, 'error', channel, { message: 'That failed.' })
          return false
        }
      )

  /** Refuses another channel to a client in as many as any page needs. */
  const isFull = (client, channel) => {
    if (client.channels.has(channel) || client.channels.size < MAX_CHANNELS)
      return false
    send(client, 'error', channel, { message: 'Too many channels.' })
    return true
  }

  /** A join: `payload` is what the client sent with it. */
  const join = (client, channel, payload = {}) => {
    if (isFull(client, channel)) return
    const handler = handlerOf(channel)
    // No `authorize`, and anyone may. Already in: a rejoin changes the activity.
    if (!handler || !handler.authorize || client.channels.has(channel))
      return admit(client, channel, payload)
    const { id } = client
    // What the client says on the channel meanwhile waits for the answer.
    const held = []
    client.joining.set(channel, held)
    return authorized(handler, client, channel, payload).then((ok) => {
      client.joining.delete(channel)
      // Admitted, and still here as who was asked about: a client gone or
      // signed out meanwhile is no member. Others may have been let in too.
      if (ok && clients.get(id) === client && !isFull(client, channel))
        admit(client, channel, payload)
      // Each as if it came now: a join among them holds the rest again.
      if (clients.get(client.id) === client)
        held.forEach((message) => take(client, message))
    })
  }

  const admit = (client, channel, payload) => {
    const { activity } = payload
    if (!channels.has(channel)) channels.set(channel, new Set())
    channels.get(channel).add(client.id)
    client.channels.add(channel)
    client.activity[channel] =
      typeof activity === 'string' && ACTIVITY.test(activity) ? activity : ''
    call('join', channel, client, payload)
    for (const message of (retained.get(channel) || new Map()).values())
      if (client.send) client.send(message)
    announce(channel)
  }

  const leave = (client, channel) => {
    if (!client.channels.has(channel)) return
    const set = channels.get(channel)
    if (set) {
      set.delete(client.id)
      if (!set.size) {
        channels.delete(channel)
        retained.delete(channel)
      }
    }
    client.channels.delete(channel)
    delete client.activity[channel]
    call('leave', channel, client)
    announce(channel)
  }

  /** The Drupal roles an account's userinfo claims. */
  const rolesOf = (user) => {
    const roles = user && user[rolesClaim]
    return Array.isArray(roles) && roles.every((r) => typeof r === 'string')
      ? roles
      : []
  }

  /**
   * Whether an account may go on as this client: anyone may where nobody was
   * signed in, else only the same account, with every role it had.
   */
  const continues = (client, user) =>
    !client.signedIn ||
    (!!user &&
      sameAccount(client.user, user) &&
      client.roles.every((role) => rolesOf(user).includes(role)))

  const hello = (client) =>
    send(client, 'hello', undefined, {
      id: client.id,
      name: client.name,
      resume: client.resume,
      channels: [...client.channels],
    })

  /** Forgets a client: it leaves its channels, and nothing resumes it. */
  const end = (client) => {
    clearTimeout(client.expiry)
    for (const channel of [...client.channels]) leave(client, channel)
    clients.delete(client.id)
  }

  /**
   * A new socket: a fresh identity, or the one its resume token names. The
   * token is not enough for one who is signed in: `user` is the account the
   * new socket is proven to have, and it has to be the same one. A token
   * works once. `request` is what the socket came with, for handlers:
   * `{ headers, address }`.
   */
  const connect = (sendFn, { resume, user = null, request = null } = {}) => {
    let client = [...clients.values()].find(
      (c) => resume && c.resume === resume && continues(c, user)
    )
    const resumed = !!client
    if (client) {
      clearTimeout(client.expiry)
      // Its old socket is open still, or dead and not known to be.
      if (client.send) away(client)
      client.back = now()
      client.shown = false
      client.send = sendFn
      client.resume = token()
    } else {
      client = {
        id: token().slice(0, 12),
        resume: token(),
        user: null,
        signedIn: false,
        roles: [],
        send: sendFn,
        channels: new Set(),
        activity: {},
        joining: new Map(),
        heard: new Map(),
        heardAll: { at: 0, sent: 0 },
        // When it was last heard, and since when it may have missed what was
        // sent to it, and what it has not yet said it shows.
        alive: 0,
        left: 0,
        unsaid: Infinity,
        back: -Infinity,
        shown: false,
        asks: { from: now(), count: 0 },
      }
      client.name = name(null, client)
      clients.set(client.id, client)
    }
    client.request = request
    alive(client)
    // Checked for this reader, on this socket. The page says again.
    client.reads = new Map()
    hello(client)
    if (resumed) missed(client)
    for (const channel of client.channels) {
      call('resume', channel, client)
      announce(channel)
    }
    return client
  }

  /**
   * A dropped socket: the identity waits a while for a resume. A reload's
   * old socket can close after its new one has resumed, so a close only
   * detaches the socket it belongs to.
   */
  const disconnect = (client, sendFn) => {
    if (sendFn && client.send !== sendFn) return
    client.send = null
    away(client)
    for (const channel of client.channels) announce(channel)
    client.expiry = setTimeout(() => end(client), RESUME_MS)
    if (client.expiry.unref) client.expiry.unref()
  }

  /** A client is there: it has just said something, or answered a ping. */
  const alive = (client) => {
    client.alive = now()
  }

  /**
   * A client's socket is gone, and was from when the client was last heard:
   * what it was told since may not have reached it. One not heard since it
   * came back has been away all along.
   */
  const away = (client) => {
    client.left =
      client.alive > client.back
        ? client.alive
        : Math.min(client.left, client.alive)
    // It was still saying what it shows, so the earlier absence counts too.
    const saying = !client.shown || client.back >= now() - LATE_MS
    client.unsaid = Math.min(saying ? client.unsaid : Infinity, client.left)
    for (const [key, { sent }] of client.heard)
      if (sent >= client.left) client.heard.delete(key)
    if (client.heardAll.sent >= client.left)
      client.heardAll = { at: 0, sent: 0 }
  }

  /** Purged while a client was away: everything, or a listing. */
  const missed = (client) => {
    if (purgedAll >= client.left) return tellAll(client, purgedAll)
    const at = Math.max(
      0,
      ...[...purges].filter(([tag]) => LISTS.test(tag)).map(([, time]) => time)
    )
    if (at >= client.left) tell(client, [], [LIST], at)
  }

  /** Tells a client that everything changed. */
  const tellAll = (client, at) => {
    // One that is away has not heard: it asks once it is back.
    if (!client.send) return
    client.heardAll = { at, sent: now() }
    send(client, 'content:changed', undefined, { tags: [], resources: [], at })
  }

  /** Tells a client that these changed, once for each time it was checked. */
  const tell = (client, own, lists, at) => {
    // Nor has one that is away heard this.
    if (!client.send) return
    for (const { key } of own) {
      client.reads.delete(key)
      client.heard.set(key, { at, sent: now() })
    }
    const tags = own.map(({ tag }) => tag).filter((tag) => tag !== true)
    send(client, 'content:changed', undefined, {
      tags: [...new Set(tags), ...lists],
      resources: own.map(({ type, id }) => [type, id]),
      at,
    })
  }

  /**
   * Drupal purged these tags. Each client hears which resources they change
   * of what it shows and may read, and that a listing changed, without
   * which. No tags at all is everything, and goes to everyone.
   */
  const contentChanged = ({ tags = [] } = {}) => {
    const at = now()
    for (const [tag, time] of purges)
      if (at - time > purgedMs) purges.delete(tag)
    if (readTag.purged) readTag.purged(tags)
    if (!tags.length) {
      purgedAll = at
      for (const client of clients.values()) tellAll(client, at)
      return
    }
    const named = new Set(tags)
    const types = typesOf(tags)
    for (const key of [...named, ...types]) purges.set(key, at)
    const lists = tags.some((tag) => LISTS.test(tag)) ? [LIST] : []
    for (const client of clients.values()) {
      for (const [key, told] of client.heard)
        if (at - told.at > purgedMs) client.heard.delete(key)
      const own = [...client.reads.values()].filter(
        ({ tag, type }) => named.has(tag) || types.has(type)
      )
      if (own.length || lists.length) tell(client, own, lists, at)
    }
  }

  /** Whether a client may ask about one more resource this minute. */
  const mayAsk = ({ asks }) => {
    if (now() - asks.from >= 60 * 1000)
      Object.assign(asks, { from: now(), count: 0 })
    return ++asks.count <= MAX_ASKS
  }

  /** What a client says it shows, as `[type, uuid]`: each is checked. */
  const shows = (client, { resources }) => {
    const { reads } = client
    const late = now() - LATE_MS
    // One who has just come back hears of all that was purged meanwhile.
    const since = client.back >= late ? Math.min(client.unsaid, late) : late
    client.shown = true
    const check = async ([type, id]) => {
      const key = `${type},${id}`
      const tag = await readTag({ type, id }, client)
      // The client is someone else by now.
      if (client.reads !== reads) return
      // Refused, whatever an earlier check said.
      if (!tag) return reads.delete(key)
      const read = { key, type, id, tag }
      const at = Math.max(
        purges.get(tag) || 0,
        purges.get(type) || 0,
        purgedAll
      )
      const told = client.heard.get(read.key)
      const heard = Math.max(told ? told.at : 0, client.heardAll.at)
      // Purged while this was checked, or just before: it has to know.
      if (at && at >= since && heard < at) tell(client, [read], [], at)
      else if (reads.size < MAX_READS) reads.set(read.key, read)
    }
    return Promise.all(
      (Array.isArray(resources) ? resources : [])
        .slice(0, MAX_SHOWS)
        .filter(
          (r) => Array.isArray(r) && RESOURCE.test(r[0]) && UUID.test(r[1])
        )
        .filter(() => mayAsk(client))
        .map((r) =>
          check(r).catch((e) => log(`readTag failed: ${(e && e.message) || e}`))
        )
    )
  }

  /** A message to every connected client. A content change is each one's own. */
  const everyone = (type, payload) => {
    if (type === 'content:changed') return contentChanged(payload)
    for (const client of clients.values())
      send(client, type, undefined, payload)
  }

  /**
   * Drupal purged these cache tags: each client hears of what it shows and may
   * read, then each handler with `onTags` hears every tag. A handler that
   * throws or rejects is logged.
   */
  const changed = (tags) => {
    everyone('content:changed', { tags, at: now() })
    for (const [k, handler] of Object.entries(handlers)) {
      if (!handler.onTags) continue
      const failed = (e) => log(`${k} onTags failed: ${(e && e.message) || e}`)
      try {
        const result = handler.onTags(api, tags)
        if (result && typeof result.then === 'function')
          result.then(null, failed)
      } catch (e) {
        failed(e)
      }
    }
  }

  /**
   * The account Drupal says a client is, from its userinfo, or null. When
   * whoever was signed in no longer is, or has lost a role, what they were
   * let into ends with them: the client leaves its channels and gets a new
   * id, so nobody can tie the one to the other. A second `hello` tells the
   * page, which joins its channels again as who it is now.
   */
  const identify = (client, user) => {
    const renewed = !continues(client, user)
    if (renewed) {
      for (const channel of [...client.channels]) leave(client, channel)
      clients.delete(client.id)
      Object.assign(client, { id: token().slice(0, 12), resume: token() })
      clients.set(client.id, client)
    }
    client.user = user || null
    client.signedIn = !!user
    client.roles = rolesOf(user)
    client.name = name(client.user, client)
    client.reads = new Map()
    if (renewed) hello(client)
    send(client, 'identity', undefined, {
      id: client.id,
      name: client.name,
      signedIn: client.signedIn,
      roles: client.roles,
    })
    for (const channel of client.channels) announce(channel)
  }

  /** One message from a client. */
  const receive = (client, raw) => {
    alive(client)
    const message = readMessage(raw)
    if (!message)
      return send(client, 'error', undefined, {
        message: 'That message was not understood.',
      })
    return take(client, message)
  }

  /** A message that is one: handled, or held while its channel is joined. */
  const take = (client, message) => {
    const { type, channel, payload } = message
    const held = client.joining.get(channel)
    if (held) {
      if (held.length < MAX_HELD) held.push(message)
      else send(client, 'error', channel, { message: 'Too many messages.' })
      return
    }
    const handler = channel && handlerOf(channel)
    // A channel is a page, or a kind the site registered a handler for.
    if (channel && kind(channel) !== 'page' && !handler)
      return send(client, 'error', channel, { message: 'No such channel.' })
    if (type === 'join' && channel) return join(client, channel, payload)
    if (type === 'leave' && channel) return leave(client, channel)
    if (type === 'shows' && !channel) return shows(client, payload)
    if (type === 'ping') return send(client, 'pong', undefined, {})
    if (!channel || !client.channels.has(channel))
      return send(client, 'error', channel, {
        message: 'Join the channel first.',
      })
    if (handler && handler.message)
      return call('message', channel, client, type, payload)
    return send(client, 'error', channel, {
      message: 'That channel takes no messages.',
    })
  }

  const api = {
    clients,
    channels,
    members,
    send,
    broadcast,
    broadcastOthers,
    everyone,
    changed,
    identify,
    presence,
    connect,
    alive,
    disconnect,
    end,
    receive,
    join,
    leave,
    now,
    rand,
  }
  return api
}

module.exports = { createHub, readMessage, RESUME_MS, MAX_CHANNELS }
