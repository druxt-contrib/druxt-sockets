import { createSockets, DEFAULTS } from '../src/runtime/client'

/** A WebSocket stand-in the test drives. */
class FakeSocket {
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.sent = []
    FakeSocket.last = this
  }

  send(data) {
    this.sent.push(JSON.parse(data))
  }

  open() {
    this.readyState = 1
    this.onopen()
  }

  receive(message) {
    this.onmessage({
      data: typeof message === 'string' ? message : JSON.stringify(message),
    })
  }

  drop() {
    this.readyState = 3
    this.onclose()
  }
}

const storage = () => ({ getItem: jest.fn(() => null), setItem: jest.fn() })

const win = (overrides = {}) => ({
  location: { protocol: 'http:', host: 'site.test' },
  sessionStorage: storage(),
  ...overrides,
})

const store = (state = {}) => ({
  state,
  commit: jest.fn(),
  watch: jest.fn(),
})

describe('createSockets', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  test('connects, keeps its identity and rejoins its channels', () => {
    const w = win()
    const sockets = createSockets(
      { store: store() },
      { window: w, WebSocket: FakeSocket }
    )
    sockets.join('page:/en')
    sockets.connect()
    const ws = FakeSocket.last
    expect(ws.url).toBe('ws://site.test/_sockets')
    ws.open()
    expect(sockets.state.connected).toBe(true)
    expect(ws.sent).toEqual([
      { type: 'join', channel: 'page:/en', payload: { activity: '' } },
    ])

    const hellos = jest.fn()
    const off = sockets.on('hello', hellos)
    ws.receive({
      type: 'hello',
      payload: { id: 'i1', name: 'Basil', resume: 'r1' },
    })
    expect(sockets.state).toMatchObject({ id: 'i1', name: 'Basil' })
    expect(hellos).toHaveBeenCalled()
    off()
    ws.receive({
      type: 'hello',
      payload: { id: 'i1', name: 'Basil', resume: 'r1' },
    })
    expect(hellos).toHaveBeenCalledTimes(1)

    expect(sockets.state.roles).toEqual([])
    ws.receive({
      type: 'identity',
      payload: { name: 'Ed', signedIn: true, roles: ['author'] },
    })
    expect(sockets.state).toMatchObject({
      name: 'Ed',
      signedIn: true,
      roles: ['author'],
    })
    ws.receive({ type: 'identity', payload: { name: null, signedIn: false } })
    expect(sockets.state.roles).toEqual([])
    ws.receive('not json')

    sockets.send('pick', 'game:AB', { card: 1 })
    sockets.send('ready', 'game:AB')
    sockets.leave('page:/en')
    expect(ws.sent.slice(1)).toEqual([
      { type: 'pick', channel: 'game:AB', payload: { card: 1 } },
      { type: 'ready', channel: 'game:AB', payload: {} },
      { type: 'leave', channel: 'page:/en' },
    ])

    // Dropped: it comes back over wss on https, and asks for its identity in
    // a message. The token is in no URL and no storage.
    w.location.protocol = 'https:'
    ws.drop()
    expect(sockets.state.connected).toBe(false)
    jest.advanceTimersByTime(2000)
    expect(FakeSocket.last.url).toBe('wss://site.test/_sockets')
    FakeSocket.last.open()
    expect(FakeSocket.last.sent[0]).toEqual({
      type: 'resume',
      payload: { resume: 'r1', token: '' },
    })
    expect(w.sessionStorage.setItem).not.toHaveBeenCalled()
    FakeSocket.last.onerror()
  })

  test('a join carries its payload, and again on a reconnect', () => {
    const sockets = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket }
    )
    sockets.connect()
    const ws = FakeSocket.last
    ws.open()
    sockets.join('room:AB', { activity: 'cooking', secret: 's3' })
    // The same join again says nothing; a changed one does.
    sockets.join('room:AB', { activity: 'cooking', secret: 's3' })
    const off = sockets.subscribe('room:CD', () => {}, { secret: 'x' })
    expect(ws.sent).toEqual([
      {
        type: 'join',
        channel: 'room:AB',
        payload: { activity: 'cooking', secret: 's3' },
      },
      {
        type: 'join',
        channel: 'room:CD',
        payload: { activity: '', secret: 'x' },
      },
    ])
    off()
    ws.drop()
    jest.advanceTimersByTime(2000)
    const next = FakeSocket.last
    next.open()
    expect(next.sent).toEqual([
      {
        type: 'join',
        channel: 'room:AB',
        payload: { activity: 'cooking', secret: 's3' },
      },
    ])
  })

  test('opens on another origin when the site names one', () => {
    const named = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket, origin: 'https://live.test/' }
    )
    named.connect()
    expect(FakeSocket.last.url).toBe('wss://live.test/_sockets')

    const configured = createSockets(
      { store: store(), $config: { socketsOrigin: 'http://live.test:3001' } },
      { window: win(), WebSocket: FakeSocket }
    )
    configured.connect()
    expect(FakeSocket.last.url).toBe('ws://live.test:3001/_sockets')
  })

  test('a room hears by type, speaks on its channel, and leaves in one', () => {
    const sockets = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket }
    )
    sockets.connect()
    const ws = FakeSocket.last
    ws.open()
    const room = sockets.room('room:AB', { activity: 'cooking' })
    const waves = []
    const offWave = room.on('wave', ({ payload }) => waves.push(payload.from))
    room.on('wave', () => waves.push('twice'))
    ws.receive({ type: 'wave', channel: 'room:AB', payload: { from: 'ed' } })
    ws.receive({ type: 'wave', channel: 'room:CD', payload: { from: 'no' } })
    ws.receive({ type: 'other', channel: 'room:AB', payload: {} })
    expect(waves).toEqual(['ed', 'twice'])
    offWave()
    ws.receive({ type: 'wave', channel: 'room:AB', payload: { from: 'ed' } })
    expect(waves).toEqual(['ed', 'twice', 'twice'])
    room.send('wave')
    room.leave()
    room.leave()
    ws.receive({ type: 'wave', channel: 'room:AB', payload: { from: 'ed' } })
    expect(waves).toEqual(['ed', 'twice', 'twice'])
    expect(ws.sent).toEqual([
      { type: 'join', channel: 'room:AB', payload: { activity: 'cooking' } },
      { type: 'wave', channel: 'room:AB', payload: {} },
      { type: 'leave', channel: 'room:AB' },
    ])
  })

  test('ready settles when Nuxt is, or at once without it', async () => {
    let mounted
    const w = win({ onNuxtReady: (fn) => (mounted = fn) })
    const sockets = createSockets(
      { store: store() },
      { window: w, WebSocket: FakeSocket }
    )
    let settled = false
    sockets.ready.then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    mounted()
    await sockets.ready
    expect(settled).toBe(true)
    const bare = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket }
    )
    await bare.ready
  })

  test('start connects once Nuxt is ready, unless told otherwise since', async () => {
    const before = FakeSocket.last
    const early = (act) => {
      let mounted
      const sockets = createSockets(
        { store: store() },
        {
          window: win({ onNuxtReady: (fn) => (mounted = fn) }),
          WebSocket: FakeSocket,
        }
      )
      const started = sockets.start()
      act(sockets)
      mounted()
      return started
    }
    await early((sockets) => sockets.disconnect())
    expect(FakeSocket.last).toBe(before)

    await early(() => {})
    expect(FakeSocket.last).not.toBe(before)

    // One that was asked for already is the one there is.
    let asked
    await early((sockets) => {
      sockets.disconnect()
      sockets.connect()
      asked = FakeSocket.last
    })
    expect(FakeSocket.last).toBe(asked)
  })

  test('backs off, and survives a socket that cannot be made', () => {
    let fail = true
    const Throwing = function (url) {
      if (fail) throw new Error('nope')
      return new FakeSocket(url)
    }
    const sockets = createSockets(
      {},
      { window: win(), WebSocket: Throwing, path: '/_live' }
    )
    sockets.connect()
    fail = false
    jest.advanceTimersByTime(1500)
    expect(FakeSocket.last.url).toBe('ws://site.test/_live')
    // Nothing is sent before the socket opens.
    sockets.send('x', 'page:/')
    expect(FakeSocket.last.sent).toEqual([])
  })

  /** A signed-in page, and what its socket says and hears. */
  const signedInPage = () => {
    const s = store()
    const auth = { loggedIn: true, token: 'Bearer one' }
    const $auth = {
      get loggedIn() {
        return auth.loggedIn
      },
      strategy: { token: { get: () => auth.token } },
    }
    const sockets = createSockets(
      { store: s, $auth },
      { window: win(), WebSocket: FakeSocket, refresh: false }
    )
    sockets.connect()
    FakeSocket.last.open()
    const hello = (id, resume = `r-${id}`) =>
      FakeSocket.last.receive({
        type: 'hello',
        payload: { id, name: null, resume, channels: [] },
      })
    const identity = (signedIn) =>
      FakeSocket.last.receive({
        type: 'identity',
        payload: { name: signedIn ? 'Ed' : null, signedIn, roles: [] },
      })
    /** What was sent since the last look. */
    const sent = () => FakeSocket.last.sent.splice(0)
    const reconnect = () => {
      FakeSocket.last.drop()
      jest.advanceTimersByTime(2000)
      FakeSocket.last.open()
    }
    return { sockets, auth, hello, identity, sent, reconnect }
  }

  test('a page that loads again does not resume the last one', () => {
    const w = win()
    const page = () => {
      createSockets({}, { window: w, WebSocket: FakeSocket }).connect()
      FakeSocket.last.open()
      return FakeSocket.last
    }
    page().receive({ type: 'hello', payload: { id: 'a', resume: 'r' } })
    const again = page()
    expect(again.url).toBe('ws://site.test/_sockets')
    expect(again.sent).toEqual([])
  })

  test('a reconnect proves its reader, and waits for the answer', () => {
    const { sockets, hello, identity, sent, reconnect } = signedInPage()
    sockets.join('room:AB')
    hello('a')
    identity(true)
    sent()
    reconnect()
    expect(sent()).toEqual([
      { type: 'resume', payload: { resume: 'r-a', token: 'one' } },
      { type: 'join', channel: 'room:AB', payload: { activity: '' } },
    ])
    // The first hello is not the answer.
    hello('b')
    expect(sockets.state.id).toBe('a')
    hello('a', 'r-next')
    expect(sockets.state).toMatchObject({ id: 'a', signedIn: false })
    identity(true)
    expect(sockets.state.signedIn).toBe(true)
    expect(sent()).toEqual([])
    // A token is for one resume: the next has the new one.
    reconnect()
    expect(sent()[0].payload.resume).toBe('r-next')
  })

  test('a reader who has changed joins the channels again', () => {
    const { sockets, hello, sent } = signedInPage()
    sockets.join('room:AB')
    hello('a')
    sent()
    hello('b')
    expect(sockets.state.id).toBe('b')
    expect(sent()).toEqual([
      { type: 'join', channel: 'room:AB', payload: { activity: '' } },
    ])
  })

  test('a channel refused before the sign-in counts is asked for again', () => {
    const { sockets, hello, identity, sent } = signedInPage()
    sockets.join('room:AB')
    sockets.join('room:CD')
    hello('a')
    const refuse = (channel) =>
      FakeSocket.last.receive({ type: 'error', channel, payload: {} })
    refuse('room:AB')
    refuse('room:CD')
    sockets.leave('room:CD')
    sent()
    identity(true)
    expect(sent()).toEqual([
      { type: 'join', channel: 'room:AB', payload: { activity: '' } },
    ])
  })

  test('sends a replaced token, and tries again when taken for nobody', () => {
    const { auth, hello, identity, sent, reconnect } = signedInPage()
    const minute = () => jest.advanceTimersByTime(60000)
    hello('a')
    identity(true)
    sent()
    minute()
    expect(sent()).toEqual([])
    auth.token = 'Bearer two'
    minute()
    expect(sent()).toEqual([{ type: 'auth', payload: { token: 'two' } }])
    // Drupal was not there to check it: the same token again.
    identity(false)
    minute()
    expect(sent()).toEqual([{ type: 'auth', payload: { token: 'two' } }])
    // Signed out in the page: nothing to try.
    auth.loggedIn = false
    minute()
    expect(sent()).toEqual([])
    reconnect()
    expect(sent()[0].payload).toEqual({ resume: 'r-a', token: '' })
  })

  test('a signed-in editor sends their token, and again on sign-in or out', () => {
    const s = store()
    const $auth = {
      loggedIn: true,
      strategy: { token: { get: () => 'Bearer abc' } },
    }
    const sockets = createSockets(
      { store: s, $auth },
      { window: win(), WebSocket: FakeSocket, refresh: false }
    )
    sockets.connect()
    FakeSocket.last.open()
    expect(FakeSocket.last.sent[0]).toEqual({
      type: 'auth',
      payload: { token: 'abc' },
    })

    const [getter, onChange] = s.watch.mock.calls[0]
    expect(getter({ auth: { loggedIn: true } })).toBe(true)
    expect(getter({})).toBe(undefined)
    $auth.loggedIn = false
    onChange()
    expect(FakeSocket.last.sent[1]).toEqual({
      type: 'auth',
      payload: { token: '' },
    })
  })

  test("makes its state with the app's own Vue", () => {
    const AppVue = { observable: jest.fn((o) => ({ ...o, app: true })) }
    const sockets = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket, Vue: AppVue }
    )
    expect(AppVue.observable).toHaveBeenCalled()
    expect(sockets.state.app).toBe(true)
  })

  test('defaults', () => {
    expect(DEFAULTS).toEqual({
      path: '/_sockets',
      refresh: true,
      freshFor: 15000,
      resumeOnReload: false,
    })
  })
})

describe('content changes', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  const setup = (state, extra = {}) => {
    const interceptors = []
    const s = store(state)
    const w = win(extra.window)
    const context = {
      store: s,
      $druxt: {
        axios: {
          interceptors: { request: { use: (fn) => interceptors.push(fn) } },
        },
      },
    }
    const sockets = createSockets(context, { window: w, WebSocket: FakeSocket })
    sockets.connect()
    FakeSocket.last.open()
    const change = (tags, ...ids) =>
      FakeSocket.last.receive({
        type: 'content:changed',
        payload: { tags, resources: ids.map((id) => ['node--recipe', id]) },
      })
    return { s, sockets, change, interceptor: interceptors[0], w }
  }

  const state = () => ({
    druxt: {
      resources: {
        'node--recipe': {
          u1: {
            _default: { data: { attributes: { drupal_internal__nid: 1 } } },
          },
          u2: { _default: { data: { attributes: {} } } },
        },
      },
      collections: { 'node--recipe': {} },
    },
    // As their stores register: beside `druxt`, not inside it.
    'druxt/views': { results: {} },
    druxtMenu: { entities: {}, loaded: {} },
  })

  test('flushes what the change names and refetches what shows it', async () => {
    const fetched = jest.fn(() => Promise.resolve())
    const entity = (uuid) => ({
      $options: { name: 'DruxtEntity' },
      type: 'node--recipe',
      uuid,
      $fetch: fetched,
      $children: [],
    })
    const root = {
      $options: { name: 'Root' },
      $children: [
        entity('u1'),
        entity('u3'),
        { $options: { name: 'DruxtView' }, $children: [] },
      ],
    }
    const { s, sockets, change } = setup(state(), { window: { $nuxt: root } })
    change(['node:1'], 'u1')
    expect(s.commit.mock.calls).toEqual([
      ['druxt/flushResource', { type: 'node--recipe', id: 'u1' }],
      ['druxt/flushCollection', { type: 'node--recipe' }],
    ])
    expect(fetched).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(sockets.state.updatedAt).toBeGreaterThan(0)
  })

  test('a list with something that changed is flushed, and no other', () => {
    const page = state()
    page.druxt.collections['node--page'] = {}
    const { s, sockets, change } = setup(page)
    const flushed = () =>
      s.commit.mock.calls
        .splice(0)
        .filter(([name]) => name === 'druxt/flushCollection')
        .map(([, { type }]) => type)
    change(['node:1'], 'u1')
    expect(flushed()).toEqual(['node--recipe'])
    // What is held stays in the store, so its list is whole.
    sockets.hold((type, id) => id === 'u1')
    change(['node:1'], 'u1')
    expect(flushed()).toEqual([])
  })

  test('says what the page shows, and again what may have changed', () => {
    const page = state()
    const { s, change } = setup(page)
    const recipes = page.druxt.resources['node--recipe']
    const ws = FakeSocket.last
    /** The resources said since the last look, by message. */
    const said = () => {
      jest.advanceTimersByTime(200)
      return ws.sent
        .splice(0)
        .filter((m) => m.type === 'shows')
        .map((m) => m.payload.resources.map(([, id]) => id))
    }
    ws.receive({ type: 'hello', payload: { id: 'a', resume: 'r' } })
    expect(said()).toEqual([['u1', 'u2']])

    // The store gets more: only that is new, in messages the server takes.
    const [getter, onChange] = s.watch.mock.calls[0]
    for (let i = 3; i < 63; i++) recipes[`u${i}`] = recipes.u2
    expect(getter(page)).toHaveLength(62)
    expect(getter({})).toEqual([])
    onChange()
    expect(said().map((ids) => ids.length)).toEqual([50, 10])
    onChange()
    expect(said()).toEqual([])

    // One changed, then a listing, then everything.
    change(['node:1'], 'u1')
    expect(said()).toEqual([['u1']])
    change(['_list'])
    expect(said()).toEqual([])
    change([])
    expect(said().flat()).toHaveLength(62)

    // Another reader: the server has to check them all.
    ws.receive({ type: 'identity', payload: { signedIn: true } })
    expect(said().flat()).toHaveLength(62)
    // Dropped: it waits for the next socket.
    onChange()
    ws.drop()
    recipes.u99 = recipes.u2
    expect(said()).toEqual([])
  })

  test('a held entity keeps what it shows', () => {
    const fetched = jest.fn(() => Promise.resolve())
    const root = {
      $options: { name: 'DruxtEntity' },
      type: 'node--recipe',
      uuid: 'u1',
      $fetch: fetched,
      $children: [],
    }
    const { s, sockets, change } = setup(state(), { window: { $nuxt: root } })
    const release = sockets.hold((type, id) => id === 'u1')
    change(['node:1'], 'u1')
    expect(s.commit).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
    // Saved: it follows Drupal again.
    release()
    release()
    change(['node:1'], 'u1')
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  test('a site hears of a change once the store is flushed', () => {
    const { s, sockets, change } = setup(state())
    const flushed = []
    sockets.on('content:changed', ({ payload }) =>
      flushed.push([payload.resources, s.commit.mock.calls.length])
    )
    // The item, and the list it is in.
    change(['node:1'], 'u1')
    expect(flushed).toEqual([[[['node--recipe', 'u1']], 2]])
  })

  test('everything, and lists, flush in bulk', () => {
    const { s, change } = setup(state())
    change(['_list'])
    expect(s.commit.mock.calls.splice(0)).toEqual([
      ['druxt/flushCollection', { type: 'node--recipe' }],
      ['druxt/views/flushResults', {}],
      ['druxtMenu/flushEntities', {}],
    ])
    change([])
    expect(s.commit.mock.calls).toEqual([
      ['druxt/flushResource', { type: 'node--recipe', id: 'u1' }],
      ['druxt/flushResource', { type: 'node--recipe', id: 'u2' }],
      ['druxt/flushCollection', { type: 'node--recipe' }],
      ['druxt/views/flushResults', {}],
      ['druxtMenu/flushEntities', {}],
    ])
  })

  test('everything, on a store without views, menus or resources', () => {
    const { s, change } = setup({ druxt: { resources: { 'node--a': null } } })
    change([])
    expect(s.commit).not.toHaveBeenCalled()
    const bare = setup({})
    bare.change([])
    expect(bare.s.commit).not.toHaveBeenCalled()
  })

  test('a change that names nothing does nothing', () => {
    const { s, change } = setup(state())
    change(['rendered'], 'gone')
    expect(s.commit).not.toHaveBeenCalled()
  })

  test('for a moment after a change, requests ask past the cache', () => {
    const { change, interceptor } = setup(state())
    expect(interceptor({})).toEqual({})
    change(['rendered'])
    expect(interceptor({}).headers).toEqual({ 'Cache-Control': 'no-cache' })
    expect(interceptor({ headers: { a: 1 } }).headers).toEqual({
      a: 1,
      'Cache-Control': 'no-cache',
    })
    jest.advanceTimersByTime(16000)
    jest.setSystemTime(Date.now() + 16000)
    expect(interceptor({})).toEqual({})
  })
})

describe('subscribe', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  const open = () => {
    const sockets = createSockets(
      { store: store() },
      { window: win(), WebSocket: FakeSocket, refresh: false }
    )
    sockets.connect()
    FakeSocket.last.open()
    return { sockets, ws: FakeSocket.last }
  }

  test('hears every type on its channel, and only its channel', () => {
    const { sockets, ws } = open()
    const fn = jest.fn()
    sockets.subscribe('game:A', fn)
    ws.receive({ type: 'game', channel: 'game:A', payload: { turn: 1 } })
    ws.receive({ type: 'error', channel: 'game:A', payload: {} })
    ws.receive({ type: 'game', channel: 'game:B', payload: { turn: 9 } })
    ws.receive({ type: 'content:changed', payload: { tags: [] } })
    expect(fn.mock.calls.map(([m]) => m.type)).toEqual(['game', 'error'])
    expect(fn.mock.calls[0][0].payload).toEqual({ turn: 1 })
  })

  test('joins once per channel and leaves with the last subscriber', () => {
    const { sockets, ws } = open()
    const a = jest.fn()
    const b = jest.fn()
    const offA = sockets.subscribe('page:/en', a, { activity: 'editing' })
    const offB = sockets.subscribe('page:/en', b, { activity: 'editing' })
    expect(ws.sent).toEqual([
      { type: 'join', channel: 'page:/en', payload: { activity: 'editing' } },
    ])
    offA()
    offA()
    expect(ws.sent).toHaveLength(1)
    ws.receive({ type: 'presence', channel: 'page:/en', payload: {} })
    expect(a).not.toHaveBeenCalled()
    expect(b).toHaveBeenCalledTimes(1)
    offB()
    expect(ws.sent.slice(1)).toEqual([{ type: 'leave', channel: 'page:/en' }])
  })

  test('a new activity on a joined channel joins again with it', () => {
    const { sockets, ws } = open()
    const off = sockets.subscribe('page:/en', jest.fn())
    sockets.subscribe('page:/en', jest.fn(), { activity: 'editing' })
    off()
    expect(ws.sent).toEqual([
      { type: 'join', channel: 'page:/en', payload: { activity: '' } },
      { type: 'join', channel: 'page:/en', payload: { activity: 'editing' } },
    ])
  })

  test('join and leave share the count', () => {
    const { sockets, ws } = open()
    const fn = jest.fn()
    sockets.join('page:/en')
    sockets.subscribe('page:/en', fn)
    sockets.leave('page:/en')
    sockets.leave('page:/en')
    ws.receive({ type: 'presence', channel: 'page:/en', payload: {} })
    expect(fn).toHaveBeenCalledTimes(1)
    expect(ws.sent).toHaveLength(1)
  })

  test('a reconnect rejoins each channel once, with its latest activity', () => {
    const { sockets, ws } = open()
    sockets.subscribe('page:/en', jest.fn())
    sockets.subscribe('page:/en', jest.fn(), { activity: 'editing' })
    ws.drop()
    jest.advanceTimersByTime(2000)
    FakeSocket.last.open()
    expect(FakeSocket.last.sent).toEqual([
      { type: 'join', channel: 'page:/en', payload: { activity: 'editing' } },
    ])
  })
})

describe('channels', () => {
  /** An open client, and what its socket has sent since the last look. */
  const open = (options = {}, w = win()) => {
    const sockets = createSockets(
      { store: store() },
      { window: w, WebSocket: FakeSocket, ...options }
    )
    sockets.connect()
    const ws = FakeSocket.last
    ws.open()
    return { sockets, ws, w, sent: () => ws.sent.splice(0) }
  }

  test('the same function twice is two listeners', () => {
    const { sockets, ws } = open()
    const fn = jest.fn()
    const off = sockets.subscribe('room:A', fn)
    const offLater = sockets.subscribe('room:A', fn, { activity: 'editing' })
    off()
    off()
    ws.receive({ type: 'x', channel: 'room:A', payload: {} })
    expect(fn).toHaveBeenCalledTimes(1)
    offLater()
    expect(ws.sent.pop()).toEqual({ type: 'leave', channel: 'room:A' })
  })

  test('what each join sends goes together, until that one ends', () => {
    const { sockets, sent } = open()
    sockets.join('room:A', { secret: 's' })
    const off = sockets.subscribe('room:A', () => {}, 'editing')
    const offQuiet = sockets.subscribe('room:A', () => {})
    expect(sent().map(({ payload }) => payload)).toEqual([
      { secret: 's', activity: '' },
      { secret: 's', activity: 'editing' },
    ])
    off()
    expect(sent()).toEqual([
      {
        type: 'join',
        channel: 'room:A',
        payload: { secret: 's', activity: '' },
      },
    ])
    offQuiet()
    sockets.leave('room:B')
    expect(sent()).toEqual([])
    sockets.leave('room:A')
    sockets.leave('room:A')
    expect(sent()).toEqual([{ type: 'leave', channel: 'room:A' }])
  })

  test('a later listener hears who is there, and not who was', () => {
    const { sockets, ws } = open()
    const people = [{ id: 'ed' }]
    const present = {
      type: 'presence',
      channel: 'room:A',
      payload: { people },
    }
    const off = sockets.subscribe('room:A', () => {})
    ws.receive(present)
    const later = jest.fn()
    const offLater = sockets.subscribe('room:A', later)
    expect(later).toHaveBeenCalledWith(present)
    off()
    offLater()
    // One on its way as the page left.
    ws.receive(present)
    const back = jest.fn()
    sockets.subscribe('room:A', back)
    expect(back).not.toHaveBeenCalled()
    // Another reader does not get the last one's.
    ws.receive(present)
    ws.receive({ type: 'hello', payload: { id: 'a', resume: 'r' } })
    const other = jest.fn()
    sockets.subscribe('room:A', other)
    expect(other).not.toHaveBeenCalled()
  })

  test('a member cannot speak as the server does', () => {
    const { sockets, ws } = open()
    ws.receive({
      type: 'hello',
      payload: { id: 'me', name: null, resume: 'r' },
    })
    const heard = jest.fn()
    const told = jest.fn()
    sockets.subscribe('echo:A', heard)
    for (const type of ['hello', 'identity', 'content:changed']) {
      sockets.on(type, told)
      ws.receive({
        type,
        channel: 'echo:A',
        payload: { id: 'x', name: 'Mallory', signedIn: true, roles: ['admin'] },
      })
    }
    expect(sockets.state).toMatchObject({
      id: 'me',
      signedIn: false,
      roles: [],
    })
    expect(told).not.toHaveBeenCalled()
    // On its channel it is a message like any other.
    expect(heard).toHaveBeenCalledTimes(3)
  })

  test('a leave that could not be sent is sent on the resume', () => {
    jest.useFakeTimers()
    const { sockets, ws } = open()
    const hello = (channels) =>
      FakeSocket.last.receive({
        type: 'hello',
        payload: { id: 'me', name: null, resume: 'r', channels },
      })
    hello([])
    for (const key of ['left', 'back', 'kept']) sockets.join(`page:/${key}`)
    ws.drop()
    sockets.leave('page:/left')
    sockets.leave('page:/back')
    sockets.join('page:/back')
    jest.advanceTimersByTime(2000)
    FakeSocket.last.open()
    hello([])
    // `other` is not this page's to leave: it may join it in a moment.
    hello(['page:/left', 'page:/back', 'page:/kept', 'room:other'])
    const leaves = () =>
      FakeSocket.last.sent
        .filter(({ type }) => type === 'leave')
        .map(({ channel }) => channel)
    expect(leaves()).toEqual(['page:/left'])
    hello(['page:/left'])
    expect(leaves()).toHaveLength(1)
    jest.useRealTimers()
  })

  test('a new connection ends the one before it', () => {
    jest.useFakeTimers()
    const { sockets, ws } = open()
    const timers = jest.getTimerCount()
    ws.close = jest.fn()
    sockets.connect()
    expect(ws.close).toHaveBeenCalledTimes(1)
    expect(sockets.state.connected).toBe(false)
    FakeSocket.last.open()
    expect(sockets.state.connected).toBe(true)
    // Nothing the old one still has to say counts, and its check has ended.
    ws.receive({ type: 'hello', payload: { id: 'old' } })
    expect(sockets.state.id).toBe(null)
    expect(jest.getTimerCount()).toBe(timers)
    jest.useRealTimers()
  })

  test('a send says whether it went out', () => {
    const { sockets, ws } = open()
    expect(sockets.send('wave', 'room:A')).toBe(true)
    expect(sockets.room('room:A').send('wave')).toBe(true)
    ws.readyState = 2
    expect(sockets.send('wave', 'room:A')).toBe(false)
  })

  test('a client that disconnects stays away until it connects', () => {
    jest.useFakeTimers()
    const { sockets, ws } = open()
    ws.close = jest.fn()
    sockets.disconnect()
    expect(ws.close).toHaveBeenCalled()
    ws.drop()
    expect(sockets.state.connected).toBe(false)
    jest.advanceTimersByTime(60000)
    expect(FakeSocket.last).toBe(ws)
    sockets.connect()
    expect(FakeSocket.last).not.toBe(ws)
    FakeSocket.last.open()
    // The old one closes late, and it is not this one.
    ws.drop()
    expect(sockets.state.connected).toBe(true)
    jest.useRealTimers()
    createSockets({}, { window: win(), WebSocket: FakeSocket }).disconnect()
  })

  test('a reload goes on as the same person when the site says so', () => {
    const kept = {}
    const on = {}
    const page = () =>
      win({
        sessionStorage: {
          getItem: (key) => kept[key] || null,
          setItem: (key, value) => {
            kept[key] = value
          },
          removeItem: (key) => delete kept[key],
        },
        addEventListener: (type, fn) => {
          on[type] = fn
        },
      })
    const { ws } = open({ resumeOnReload: true }, page())
    on.pagehide()
    expect(kept).toEqual({})
    ws.receive({ type: 'hello', payload: { id: 'a', resume: 'r1' } })
    // A second tab made from this one finds nothing.
    expect(kept).toEqual({})
    on.pagehide()
    expect(Object.values(kept)).toEqual(['r1'])

    const again = open({ resumeOnReload: true }, page())
    expect(kept).toEqual({})
    expect(again.ws.sent[0]).toEqual({
      type: 'resume',
      payload: { resume: 'r1', token: '' },
    })
    // Back from the browser's cache, nothing is left for another tab.
    on.pagehide()
    on.pageshow()
    expect(kept).toEqual({})

    // Without storage, and without the option, it starts anew.
    const bare = win({ addEventListener: () => {} })
    delete bare.sessionStorage
    expect(open({ resumeOnReload: true }, bare).ws.sent).toEqual([])
    kept['druxt-sockets-resume'] = 'r2'
    expect(open({}, page()).ws.sent).toEqual([])
  })
})
