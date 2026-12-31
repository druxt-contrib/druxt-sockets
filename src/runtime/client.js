/**
 * The browser half: one WebSocket for the whole app.
 *
 * `subscribe(channel, fn, { activity, ...payload })` hears every message on
 * a channel and returns its own end; `join(channel, { activity, ...payload })`
 * and `leave(channel)` do the same without a listener. The payload goes to
 * the server with the join, for a handler that authorizes it: a room's
 * secret, say. Joins are counted per channel, so the server is only
 * told to leave when the last of them ends, and what each sends with its join
 * goes as one payload. `send(type, channel, payload)` answers whether the
 * message went out, and `on(type, handler)` hears the rest. `room(channel)` bundles a join, its
 * listeners and its send, and leaves in one call. A dropped socket reconnects
 * with exponential backoff and resumes its identity with the token the server
 * gave it, so a phone that sleeps comes back as the same person. The token is
 * in this page's memory only: a page that loads again may have another
 * reader, and starts anew, unless the site sets `resumeOnReload`. `ready` settles once the app is mounted, which is
 * when the plugin connects, so nothing the socket sets differs between the
 * server's render and the browser's.
 *
 * The page tells the server which resources it holds. When Drupal purges, it
 * hears `content:changed` with those it may read that changed, and refetches
 * what it shows of them. `hold(fn)` registers a test for an entity this page
 * must not refetch, such as one with an unsaved draft, and returns its end.
 */
import Vue from 'vue'
import { affected, shown, shows } from './refresh'

const MAX_DELAY = 30000

/** How often to look for a token the server does not have, in ms. */
const TOKEN_CHECK = 60000

/** How many resources go in one message, which may be 8 KB. */
const SHOWS = 50

/** How long to gather what a page shows before telling the server, in ms. */
const GATHER = 200

export const DEFAULTS = {
  path: '/_sockets',
  refresh: true,
  freshFor: 15000,
  resumeOnReload: false,
}

/** What the server says to a socket, and never on a channel. */
const OWN = new Set(['hello', 'identity', 'content:changed'])

/** Where a tab keeps its token while its page loads again. */
const RESUME_KEY = 'druxt-sockets-resume'

export function createSockets(context, options = {}) {
  const { path, refresh, freshFor, resumeOnReload } = {
    ...DEFAULTS,
    ...options,
  }
  const { store } = context
  const win = options.window || window
  const Socket = options.WebSocket || win.WebSocket
  // Read when needed: auth-next's plugin runs after this one.
  const auth = () => context.$auth
  // The app's Vue: a linked package resolves its own copy, which the app
  // cannot watch.
  const state = (options.Vue || Vue).observable({
    connected: false,
    id: null,
    name: null,
    signedIn: false,
    roles: [],
    updatedAt: 0,
  })
  const handlers = new Map()
  /** Per channel: `{ holders, payload }`, each join's payload and all of them. */
  const joined = new Map()
  const listeners = new Map()
  /** Per channel, who is there, for a listener that comes later. */
  const present = new Map()
  const holds = []
  let socket = null
  let attempts = 0
  let timer = null
  let resume = null
  /** `disconnect` was called: a socket that closes stays closed. */
  let stopped = false
  /** How many `hello`s this socket has still to hear before it is settled. */
  let hellos = 0
  /** The token last sent. */
  let sent = ''
  let tokenCheck = null
  /** Channels the server refused, for when the reader is signed in. */
  const refused = new Set()
  /** Channels left with the socket down, for the server to hear of. */
  const left = new Set()

  // Mounted, under Nuxt; at once anywhere else.
  const ready = new Promise((resolve) =>
    typeof win.onNuxtReady === 'function' ? win.onNuxtReady(resolve) : resolve()
  )

  const emit = (message) =>
    (handlers.get(message.type) || []).forEach((fn) => fn(message))
  /** Whether it went out: with no open socket, nothing does. */
  const raw = (message) => {
    if (!socket || socket.readyState !== 1) return false
    socket.send(JSON.stringify(message))
    return true
  }

  // Kept only while the page is away, so that a second tab made from this one
  // finds nothing to go on with. Without storage, a reload starts anew.
  const stored = (fn) => {
    try {
      return fn(win.sessionStorage)
    } catch (e) {
      return null
    }
  }
  if (resumeOnReload) {
    resume = stored((s) => s.getItem(RESUME_KEY))
    stored((s) => s.removeItem(RESUME_KEY))
    win.addEventListener('pagehide', () => {
      if (resume) stored((s) => s.setItem(RESUME_KEY, resume))
    })
    // Back from the browser's cache, this page has it in memory still.
    win.addEventListener('pageshow', () =>
      stored((s) => s.removeItem(RESUME_KEY))
    )
  }

  /** The signed-in reader's token, or nothing. */
  const bearer = () => {
    const $auth = auth()
    const token =
      $auth &&
      $auth.loggedIn &&
      $auth.strategy.token &&
      $auth.strategy.token.get()
    return token ? String(token).replace(/^Bearer\s+/i, '') : ''
  }

  /** Sends that token, for the server to check with Drupal. */
  const authenticate = () => {
    sent = bearer()
    raw({ type: 'auth', payload: { token: sent } })
  }

  /** A token that was replaced, or that Drupal was not there to check. */
  const keepSignedIn = () => {
    const token = bearer()
    if (token && (token !== sent || !state.signedIn)) authenticate()
  }

  const rejoin = (channels) => {
    for (const channel of channels)
      if (joined.has(channel))
        raw({ type: 'join', channel, payload: joined.get(channel).payload })
  }

  /**
   * The server's `hello`: who this socket is. After a resume the first is for
   * the client the socket would be without it, and the second is the answer.
   * Any later one means the reader has changed, and is in no channel yet.
   */
  const greeted = ({ id, name, resume: token, channels = [] }) => {
    if (hellos > 1) {
      hellos--
      return false
    }
    const renewed = !hellos && id !== state.id
    hellos = 0
    resume = token
    Object.assign(state, { id, name, signedIn: false, roles: [] })
    present.clear()
    if (renewed) rejoin([...joined.keys()])
    // The server kept this one's channels, those left meanwhile as well.
    for (const channel of channels)
      if (left.has(channel)) raw({ type: 'leave', channel })
    left.clear()
    return true
  }

  const identified = ({ name, signedIn, roles }) => {
    const signedInNow = signedIn && !state.signedIn
    Object.assign(state, { name, signedIn, roles: roles || [] })
    // What was refused before the sign-in was checked may be allowed after.
    if (signedInNow) rejoin([...refused])
  }

  /** Ends the socket there is, which has nothing more to say. */
  const retire = () => {
    clearInterval(tokenCheck)
    state.connected = false
    if (!socket) return
    const old = socket
    socket = null
    old.onopen = old.onmessage = old.onclose = () => {}
    old.close()
  }

  const connect = () => {
    stopped = false
    clearTimeout(timer)
    retire()
    // Another host for the socket, such as one beside a CDN that does not
    // pass WebSockets: the `origin` option, or `socketsOrigin` in the public
    // runtime config, which a generated page carries. The page's own host
    // otherwise.
    const origin =
      options.origin || (context.$config && context.$config.socketsOrigin)
    const { protocol, host } = win.location
    const base = origin
      ? String(origin).replace(/^http/, 'ws').replace(/\/+$/, '')
      : `${protocol === 'https:' ? 'wss' : 'ws'}://${host}`
    const url = `${base}${path}`
    try {
      socket = new Socket(url)
    } catch (e) {
      return retry()
    }
    socket.onopen = () => {
      attempts = 0
      state.connected = true
      hellos = resume ? 2 : 1
      refused.clear()
      // In a message, not in the URL, which access logs keep. The server
      // resumes a signed-in reader only with a token of the same account.
      if (resume) {
        sent = bearer()
        raw({ type: 'resume', payload: { resume, token: sent } })
      } else if (auth() && auth().loggedIn) authenticate()
      tokenCheck = setInterval(keepSignedIn, TOKEN_CHECK)
      // The server keeps channels across a resume; a new identity rejoins.
      for (const [channel, { payload }] of joined)
        raw({ type: 'join', channel, payload })
    }
    socket.onmessage = (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch (e) {
        return
      }
      // A handler may pass on any type a member sends, these too.
      const own = !(message.channel && OWN.has(message.type))
      if (own && message.type === 'hello' && !greeted(message.payload)) return
      if (own && message.type === 'identity') identified(message.payload)
      if (message.type === 'error' && message.channel)
        refused.add(message.channel)
      // One that this page has left meanwhile is not kept.
      if (message.type === 'presence' && joined.has(message.channel))
        present.set(message.channel, message)
      if (own) emit(message)
      if (message.channel && listeners.has(message.channel))
        [...listeners.get(message.channel)].forEach(({ fn }) => fn(message))
    }
    const opened = socket
    socket.onclose = () => {
      // Another socket has taken this one's place.
      if (socket !== opened) return
      socket = null
      retire()
      if (!stopped) retry()
    }
    socket.onerror = () => {}
  }

  /** Back off: 1s, 2s, 4s… up to 30s, with jitter so tabs do not stampede. */
  const retry = () => {
    clearTimeout(timer)
    const delay =
      Math.min(MAX_DELAY, 1000 * 2 ** attempts) * (0.75 + Math.random() * 0.5)
    attempts++
    timer = setTimeout(connect, delay)
  }

  /** A join's payload: an activity, with anything else the caller sends. */
  const joining = (options) =>
    typeof options === 'string'
      ? { activity: options }
      : { activity: '', ...(options || {}) }

  /** One join's payload from all of a channel's: the last word on each key. */
  const together = (holders) => {
    const all = Object.assign({}, ...holders)
    const doing = holders.map(({ activity }) => activity).filter(Boolean)
    return { ...all, activity: doing.pop() || '' }
  }

  /** Tells the server of a join when it is the first, or says something new. */
  const settle = (channel, entry) => {
    const payload = together(entry.holders)
    if (JSON.stringify(entry.payload) === JSON.stringify(payload)) return
    entry.payload = payload
    raw({ type: 'join', channel, payload })
  }

  /** A join, held until `exit` has the same `holder`. */
  const enter = (channel, holder) => {
    const entry = joined.get(channel) || { holders: [], payload: null }
    entry.holders.push(holder)
    joined.set(channel, entry)
    left.delete(channel)
    settle(channel, entry)
  }

  /** A leave; the server hears of it when nothing holds the channel. */
  const exit = (channel, holder) => {
    const entry = joined.get(channel)
    entry.holders.splice(entry.holders.indexOf(holder), 1)
    if (entry.holders.length) return settle(channel, entry)
    joined.delete(channel)
    present.delete(channel)
    if (!raw({ type: 'leave', channel })) left.add(channel)
  }

  /** Per channel, the bare joins, for `leave` to end the last of them. */
  const bare = new Map()

  const sockets = {
    state,
    join(channel, options = '') {
      const holder = joining(options)
      if (!bare.has(channel)) bare.set(channel, [])
      bare.get(channel).push(holder)
      enter(channel, holder)
    },
    leave(channel) {
      const holder = (bare.get(channel) || []).pop()
      if (holder) exit(channel, holder)
    },
    /**
     * `fn(message)` for every message on `channel`; returns its end. One that
     * comes when the page is already there hears who else is.
     */
    subscribe(channel, fn, options = {}) {
      // An object of its own: the same function twice is two listeners.
      const listener = { fn }
      const holder = joining(options)
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel).add(listener)
      const known = present.get(channel)
      enter(channel, holder)
      if (known) fn(known)
      let done = false
      return () => {
        if (done) return
        done = true
        const set = listeners.get(channel)
        set.delete(listener)
        if (!set.size) listeners.delete(channel)
        exit(channel, holder)
      }
    },
    /** Whether the message went out: with the socket down, it did not. */
    send(type, channel, payload = {}) {
      return raw({ type, channel, payload })
    },
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, [])
      handlers.get(type).push(fn)
      return () =>
        handlers.set(
          type,
          handlers.get(type).filter((f) => f !== fn)
        )
    },
    /**
     * One channel as an object: `on(type, fn)` hears one type of message on
     * it, `send(type, payload)` speaks on it, and `leave()` ends every
     * listener and the join at once.
     */
    room(channel, options = {}) {
      const byType = new Map()
      const off = sockets.subscribe(
        channel,
        (message) =>
          (byType.get(message.type) || []).forEach((fn) => fn(message)),
        options
      )
      return {
        channel,
        on(type, fn) {
          if (!byType.has(type)) byType.set(type, new Set())
          byType.get(type).add(fn)
          return () => byType.get(type).delete(fn)
        },
        send(type, payload = {}) {
          return raw({ type, channel, payload })
        },
        leave() {
          byType.clear()
          off()
        },
      }
    },
    /** `fn(type, uuid)` returns true for an entity not to refetch. */
    hold(fn) {
      const held = { fn }
      holds.push(held)
      return () => {
        const at = holds.indexOf(held)
        if (at >= 0) holds.splice(at, 1)
      }
    },
    ready,
    connect,
    /** Connect once `ready`, unless `connect` or `disconnect` came first. */
    start: () =>
      ready.then(() => {
        if (!stopped && !socket) connect()
      }),
    /** Close the socket until `connect` is called again. */
    disconnect() {
      stopped = true
      clearTimeout(timer)
      if (socket) socket.close()
    },
  }

  if (refresh && store) watchContent(context, sockets, { freshFor, holds, win })

  // Signing in or out changes who this socket is.
  if (store && store.watch)
    store.watch(
      (s) => (s.auth || {}).loggedIn,
      () => authenticate()
    )

  return sockets
}

/** Refetch what the page shows of each change Drupal announces. */
function watchContent(context, sockets, { freshFor, holds, win }) {
  const { store } = context
  // Drupal's answers may be cached, in this browser too: for a moment after
  // a change, the Druxt client asks past that cache.
  let freshUntil = 0
  const druxtAxios = (context.$druxt || {}).axios
  if (druxtAxios && druxtAxios.interceptors) {
    druxtAxios.interceptors.request.use((config) => {
      if (Date.now() < freshUntil) {
        config.headers = config.headers || {}
        config.headers['Cache-Control'] = 'no-cache'
      }
      return config
    })
  }

  /** What the server knows this page shows. */
  const told = new Set()
  let telling = null
  const tell = () => {
    telling = null
    if (!sockets.state.connected) return
    const fresh = shown((store.state.druxt || {}).resources).filter(
      (resource) => !told.has(String(resource))
    )
    fresh.forEach((resource) => told.add(String(resource)))
    while (fresh.length)
      sockets.send('shows', undefined, { resources: fresh.splice(0, SHOWS) })
  }
  const gather = () => {
    telling = telling || setTimeout(tell, GATHER)
  }
  // Another socket, or another reader: the server checks everything again.
  for (const type of ['hello', 'identity'])
    sockets.on(type, () => {
      told.clear()
      gather()
    })
  if (store.watch) store.watch((s) => shown((s.druxt || {}).resources), gather)

  sockets.on('content:changed', ({ payload }) => {
    freshUntil = Date.now() + freshFor
    const resources = (store.state.druxt || {}).resources || {}
    const change = affected(payload, resources)
    if (!change.everything && !change.entities.length && !change.lists) return
    // The server tells of a resource once. What is still here, or comes back
    // when it is fetched again, is said again.
    for (const { type, id } of change.entities) told.delete(`${type},${id}`)
    if (change.everything) told.clear()
    gather()
    const held = (type, id) => holds.some(({ fn }) => fn(type, id))
    const flushed = new Set()
    const flush = (type, id) => {
      if (held(type, id)) return
      store.commit('druxt/flushResource', { type, id })
      flushed.add(type)
    }
    for (const { type, id } of change.entities) flush(type, id)
    if (change.everything)
      for (const [type, byId] of Object.entries(resources))
        for (const id of Object.keys(byId || {})) flush(type, id)
    // Before Druxt 0.25 a list keeps the place of what was flushed, empty.
    const lists = change.lists || change.everything
    const { collections } = store.state.druxt || {}
    for (const type of Object.keys(collections || {}))
      if (lists || flushed.has(type))
        store.commit('druxt/flushCollection', { type })
    // The view and menu stores keep their own answers, and are beside `druxt`.
    if (lists && store.state['druxt/views'])
      store.commit('druxt/views/flushResults', {})
    if (lists && store.state.druxtMenu)
      store.commit('druxtMenu/flushEntities', {})
    const refetched = []
    const visit = (vm) => {
      const drafting =
        vm.$options.name === 'DruxtEntity' && held(vm.type, vm.uuid)
      if (!drafting && shows(vm, change) && typeof vm.$fetch === 'function') {
        refetched.push(vm.$fetch())
      }
      vm.$children.forEach(visit)
    }
    if (win.$nuxt) visit(win.$nuxt)
    if (refetched.length) {
      Promise.all(refetched).finally(() => {
        sockets.state.updatedAt = Date.now()
      })
    }
  })
}
