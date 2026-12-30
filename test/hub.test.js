/**
 * @jest-environment node
 */
const assert = require('assert')
const { createHub, readMessage, MAX_CHANNELS } = require('../src/server/hub')

/** A client socket stand-in that keeps what it is sent. */
const socket = () => {
  const got = []
  const send = (data) => got.push(JSON.parse(data))
  send.got = got
  send.last = (type) => [...got].reverse().find((m) => m.type === type)
  return send
}

test('a message that is not one is refused', () => {
  assert.strictEqual(readMessage('nope'), null)
  assert.strictEqual(readMessage('[]'), null)
  assert.strictEqual(readMessage(JSON.stringify({ type: 'JOIN' })), null)
  assert.strictEqual(
    readMessage(JSON.stringify({ type: 'join', channel: 'Evil:x' })),
    null
  )
  assert.strictEqual(
    readMessage(
      JSON.stringify({ type: 'join', channel: 'page:/en', payload: [] })
    ),
    null
  )
  assert.strictEqual(readMessage('x'.repeat(9000)), null)
  assert.deepStrictEqual(
    readMessage(
      JSON.stringify({
        type: 'timer-start',
        channel: 'room:ABCD',
        payload: { step: 1 },
      })
    ),
    {
      type: 'timer-start',
      channel: 'room:ABCD',
      payload: { step: 1 },
    }
  )
})

test('a page channel tells everyone in it who is there', () => {
  const hub = createHub()
  const a = socket()
  const b = socket()
  const ca = hub.connect(a)
  const cb = hub.connect(b)
  hub.receive(
    ca,
    JSON.stringify({ type: 'join', channel: 'page:/en/recipes/borscht' })
  )
  hub.receive(
    cb,
    JSON.stringify({ type: 'join', channel: 'page:/en/recipes/borscht' })
  )
  assert.strictEqual(a.last('presence').payload.people.length, 2)
  hub.receive(
    cb,
    JSON.stringify({ type: 'leave', channel: 'page:/en/recipes/borscht' })
  )
  assert.strictEqual(a.last('presence').payload.people.length, 1)
})

test('a handler that asks for presence gets it; others do not', () => {
  const hub = createHub({ handlers: { game: { presence: true }, room: {} } })
  const a = socket()
  const ca = hub.connect(a)
  const cb = hub.connect(socket())
  for (const channel of ['game:AB', 'room:AB']) {
    hub.receive(ca, JSON.stringify({ type: 'join', channel }))
    hub.receive(cb, JSON.stringify({ type: 'join', channel }))
  }
  const heard = (channel) => a.got.filter((m) => m.channel === channel)
  assert.strictEqual(heard('game:AB').at(-1).payload.people.length, 2)
  assert.strictEqual(heard('room:AB').length, 0)
  hub.receive(cb, JSON.stringify({ type: 'leave', channel: 'game:AB' }))
  assert.strictEqual(heard('game:AB').at(-1).payload.people.length, 1)
})

test('a handler that throws or rejects is logged, not fatal', async () => {
  const log = jest.fn()
  const hub = createHub({
    log,
    handlers: {
      room: {
        join: async () => {
          throw new Error('join broke')
        },
        message: () => {
          throw new Error('message broke')
        },
        leave: () => Promise.reject(new Error('leave broke')),
      },
    },
  })
  const a = socket()
  const client = hub.connect(a)
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'room:AB' }))
  hub.receive(client, JSON.stringify({ type: 'go', channel: 'room:AB' }))
  hub.receive(client, JSON.stringify({ type: 'leave', channel: 'room:AB' }))
  await new Promise((resolve) => setImmediate(resolve))
  expect(log.mock.calls.map(([m]) => m).sort()).toEqual([
    'room join failed: join broke',
    'room leave failed: leave broke',
    'room message failed: message broke',
  ])
  const errors = a.got.filter((m) => m.type === 'error')
  assert.strictEqual(errors.length, 3)
  assert.strictEqual(errors[0].channel, 'room:AB')
  assert.strictEqual(errors[0].payload.message, 'That failed.')

  // Without a logger, still not fatal.
  const quiet = createHub({ handlers: { room: { message: () => null.x } } })
  const b = socket()
  const other = quiet.connect(b)
  quiet.receive(other, JSON.stringify({ type: 'join', channel: 'room:AB' }))
  quiet.receive(other, JSON.stringify({ type: 'go', channel: 'room:AB' }))
  assert.strictEqual(b.last('error').payload.message, 'That failed.')
})

const join = (hub, client, channel, payload) =>
  hub.receive(client, JSON.stringify({ type: 'join', channel, payload }))

const ed = { sub: '1', preferred_username: 'ed', roles: ['content_editor'] }

test('identity comes from Drupal: names, roles, and none made up', () => {
  const hub = createHub()
  const client = hub.connect(socket())
  assert.strictEqual(client.name, null)
  assert.deepStrictEqual(client.roles, [])

  hub.identify(client, ed)
  assert.strictEqual(client.name, 'ed')
  assert.deepStrictEqual(client.roles, ['content_editor'])
  assert.strictEqual(client.user, ed)

  hub.identify(client, { sub: '2', name: 'Named', roles: 'admin' })
  assert.strictEqual(client.name, 'Named')
  assert.deepStrictEqual(client.roles, [])

  hub.identify(client, { sub: '3', grants: ['x', 1] })
  assert.strictEqual(client.name, null)

  hub.identify(client, null)
  assert.strictEqual(client.signedIn, false)
  assert.strictEqual(client.user, null)
  assert.deepStrictEqual(client.roles, [])
})

test('a site names people and picks the roles claim', () => {
  const hub = createHub({
    name: (user, client) =>
      user ? user.mail : `Guest ${client.id.slice(0, 4)}`,
    rolesClaim: 'grants',
  })
  const client = hub.connect(socket())
  assert.match(client.name, /^Guest [0-9a-f]{4}$/)
  hub.identify(client, { sub: '1', mail: 'a@b.test', grants: ['x', 'y'] })
  assert.strictEqual(client.name, 'a@b.test')
  assert.deepStrictEqual(client.roles, ['x', 'y'])
})

test('activity is a short word, passed on and nothing more', () => {
  const hub = createHub()
  const a = socket()
  const ca = hub.connect(a)
  join(hub, ca, 'page:/en', { activity: 'editing' })
  assert.strictEqual(a.last('presence').payload.people[0].activity, 'editing')
  join(hub, ca, 'page:/en', { activity: '<b>' })
  assert.strictEqual(a.last('presence').payload.people[0].activity, '')
  join(hub, ca, 'page:/en')
  assert.strictEqual(a.last('presence').payload.people[0].activity, '')
})

test('presence is described per viewer', () => {
  const hub = createHub({
    name: (user) => (user ? user.preferred_username : 'guest'),
  })
  const a = socket()
  const b = socket()
  const anon = hub.connect(a)
  const signed = hub.connect(b)
  hub.identify(signed, ed)
  join(hub, anon, 'page:/en')
  join(hub, signed, 'page:/en', { activity: 'editing' })

  const seenBy = (s) => s.last('presence').payload.people
  // An anonymous viewer sees no signed-in name and no roles.
  assert.deepStrictEqual(
    seenBy(a).find((p) => p.id === signed.id),
    {
      id: signed.id,
      name: null,
      signedIn: true,
      roles: [],
      activity: 'editing',
    }
  )
  // A signed-in viewer sees everything.
  assert.deepStrictEqual(
    seenBy(b).find((p) => p.id === signed.id),
    {
      id: signed.id,
      name: 'ed',
      signedIn: true,
      roles: ['content_editor'],
      activity: 'editing',
    }
  )
  assert.strictEqual(seenBy(b).find((p) => p.id === anon.id).name, 'guest')
})

test('signing in after joining tells the channel who it is now', () => {
  const hub = createHub()
  const a = socket()
  const viewer = hub.connect(a)
  const other = hub.connect(socket())
  hub.identify(viewer, ed)
  join(hub, viewer, 'page:/en')
  join(hub, other, 'page:/en')
  const seen = () =>
    a.last('presence').payload.people.find((p) => p.id === other.id)
  assert.strictEqual(seen().signedIn, false)
  hub.identify(other, { sub: '9', name: 'Ana', roles: ['author'] })
  assert.deepStrictEqual(seen(), {
    id: other.id,
    name: 'Ana',
    signedIn: true,
    roles: ['author'],
    activity: '',
  })
})

test("a site's describe decides who is seen, and how", () => {
  const hub = createHub({
    describe: (person, viewer) =>
      person.signedIn ? { ...person, viewer: viewer.id } : null,
  })
  const a = socket()
  const anon = hub.connect(a)
  const signed = hub.connect(socket())
  hub.identify(signed, ed)
  join(hub, anon, 'page:/en')
  join(hub, signed, 'page:/en')
  const people = a.last('presence').payload.people
  assert.strictEqual(people.length, 1)
  assert.strictEqual(people[0].name, 'ed')
  assert.strictEqual(people[0].viewer, anon.id)
})

test('a purge tells a client only of its own, and a handler that listens everything', async () => {
  const log = []
  const heard = []
  const hub = createHub({
    now: () => 7,
    log: (m) => log.push(m),
    handlers: {
      order: { onTags: (h, tags) => heard.push(tags) },
      stock: { onTags: () => Promise.reject(new Error('slow')) },
      room: {},
      broken: {
        onTags: () => {
          throw new Error('no')
        },
      },
    },
  })
  const a = socket()
  hub.connect(a)
  hub.changed(['commerce_order:1', 'commerce_order_list'])
  assert.deepStrictEqual(a.last('content:changed').payload, {
    tags: ['_list'],
    resources: [],
    at: 7,
  })
  assert.deepStrictEqual(heard, [['commerce_order:1', 'commerce_order_list']])
  await new Promise((r) => setImmediate(r))
  assert.deepStrictEqual(log, [
    'broken onTags failed: no',
    'stock onTags failed: slow',
  ])
})

test('a handler authorizes a join before the client is a member', async () => {
  const joined = []
  const hub = createHub({
    handlers: {
      room: {
        authorize: (h, channel, client, payload) =>
          Promise.resolve(payload.secret === 's3'),
        join: (h, channel, client) => joined.push(client.id),
      },
    },
  })
  const a = socket()
  const ca = hub.connect(a)
  await hub.receive(
    ca,
    JSON.stringify({
      type: 'join',
      channel: 'room:AB',
      payload: { secret: 'no' },
    })
  )
  assert.strictEqual(a.last('error').payload.message, 'Not allowed.')
  assert.strictEqual(hub.members('room:AB').length, 0)
  assert.deepStrictEqual(joined, [])
  await hub.receive(
    ca,
    JSON.stringify({
      type: 'join',
      channel: 'room:AB',
      payload: { secret: 's3', activity: 'cooking' },
    })
  )
  assert.strictEqual(hub.members('room:AB').length, 1)
  assert.deepStrictEqual(joined, [ca.id])
  assert.strictEqual(ca.activity['room:AB'], 'cooking')
  // In already: a rejoin changes the activity without asking again.
  await hub.receive(
    ca,
    JSON.stringify({
      type: 'join',
      channel: 'room:AB',
      payload: { activity: 'done' },
    })
  )
  assert.strictEqual(ca.activity['room:AB'], 'done')
  assert.deepStrictEqual(joined, [ca.id, ca.id])
})

test('an authorize that fails, or outlives its client, admits nobody', async () => {
  const log = []
  let settle
  const hub = createHub({
    log: (m) => log.push(m),
    handlers: {
      room: {
        authorize: (h, channel, client, payload) =>
          payload.slow
            ? new Promise((r) => (settle = r))
            : Promise.reject(new Error('down')),
      },
    },
  })
  const a = socket()
  const ca = hub.connect(a)
  await hub.receive(ca, JSON.stringify({ type: 'join', channel: 'room:AB' }))
  assert.strictEqual(a.last('error').payload.message, 'That failed.')
  assert.strictEqual(log[0], 'room authorize failed: down')
  const b = socket()
  const cb = hub.connect(b)
  const pending = hub.receive(
    cb,
    JSON.stringify({
      type: 'join',
      channel: 'room:AB',
      payload: { slow: true },
    })
  )
  await new Promise((r) => setImmediate(r))
  hub.disconnect(cb)
  hub.clients.delete(cb.id)
  settle(true)
  await pending
  assert.strictEqual(hub.members('room:AB').length, 0)
})

test('a handler broadcasts to a channel, but for one', () => {
  const hub = createHub({
    handlers: {
      room: {
        message: (h, channel, client, type) =>
          h.broadcast(channel, 'echo', { type }, client),
      },
    },
  })
  const a = socket()
  const b = socket()
  const ca = hub.connect(a)
  const cb = hub.connect(b)
  join(hub, ca, 'room:AB')
  join(hub, cb, 'room:AB')
  hub.receive(ca, JSON.stringify({ type: 'go', channel: 'room:AB' }))
  assert.strictEqual(a.last('echo'), undefined)
  assert.deepStrictEqual(b.last('echo').payload, { type: 'go' })
})

test('broadcastOthers leaves the sender out, and insists on one', () => {
  const hub = createHub({
    handlers: {
      room: {
        message: (h, channel, client, type) =>
          h.broadcastOthers(channel, 'said', { type }, client),
      },
    },
  })
  const a = socket()
  const b = socket()
  const ca = hub.connect(a)
  const cb = hub.connect(b)
  join(hub, ca, 'room:AB')
  join(hub, cb, 'room:AB')
  hub.receive(ca, JSON.stringify({ type: 'hi', channel: 'room:AB' }))
  assert.strictEqual(a.last('said'), undefined)
  assert.deepStrictEqual(b.last('said').payload, { type: 'hi' })
  assert.throws(() => hub.broadcastOthers('room:AB', 'said', {}), TypeError)
})

test('a handler sees the user and their roles', () => {
  const seen = []
  const hub = createHub({
    handlers: {
      room: {
        message: (h, channel, client) => seen.push([client.user, client.roles]),
      },
    },
  })
  const client = hub.connect(socket())
  hub.identify(client, ed)
  join(hub, client, 'room:AB')
  hub.receive(client, JSON.stringify({ type: 'go', channel: 'room:AB' }))
  assert.deepStrictEqual(seen, [[ed, ['content_editor']]])
})

test('a dropped client resumes with its identity and channels', () => {
  const hub = createHub()
  const a = socket()
  const ca = hub.connect(a)
  const { resume, id } = a.last('hello').payload
  hub.receive(ca, JSON.stringify({ type: 'join', channel: 'page:/en' }))
  hub.disconnect(ca)
  const again = socket()
  const cb = hub.connect(again, { resume })
  assert.strictEqual(cb.id, id)
  assert.deepStrictEqual(again.last('hello').payload.channels, ['page:/en'])
  clearTimeout(ca.expiry)
})

const susan = { sub: 7, name: 'Susan', roles: ['member'] }

/** A hub with a private room, and Susan in it, dropped. */
const dropped = async (user = susan) => {
  const hub = createHub({
    handlers: { room: { authorize: () => true, presence: true } },
  })
  const client = hub.connect(socket())
  if (user) hub.identify(client, user)
  await join(hub, client, 'room:A')
  const { id, resume } = client
  hub.disconnect(client)
  /** Everything a socket hears that comes back with Susan's token. */
  const back = (options) => {
    const send = socket()
    const again = hub.connect(send, { resume, ...options })
    return { again, heard: JSON.stringify(send.got), send }
  }
  return { hub, client, id, resume, back }
}

test('a resume token alone does not bring back who was signed in', async () => {
  const { client, id, back } = await dropped()
  for (const user of [
    undefined,
    null,
    { sub: 8, name: 'Ben', roles: ['member'] },
    { name: 'Susan', roles: ['member'] },
    // The same account, which has lost a role since.
    { ...susan, roles: [] },
  ]) {
    const { again, heard } = back({ user })
    assert.notStrictEqual(again, client)
    assert.notStrictEqual(again.id, id)
    assert.doesNotMatch(heard, /room:A|Susan/)
  }
  clearTimeout(client.expiry)
})

test('the same reader resumes, by sub, and the token works once', async () => {
  const { client, back } = await dropped()
  const first = back({ user: { ...susan, sub: '7' } })
  assert.strictEqual(first.again, client)
  assert.deepStrictEqual(first.send.last('hello').payload.channels, ['room:A'])
  assert.notStrictEqual(back({ user: susan }).again, client)
})

test('with no sub, an account is what it says', async () => {
  const named = { name: 'Susan' }
  const { client, back } = await dropped(named)
  assert.notStrictEqual(back({ user: { name: 'Ben' } }).again, client)
  assert.strictEqual(back({ user: { name: 'Susan' } }).again, client)
})

test('with nobody signed in, the token is enough', async () => {
  const { client, back } = await dropped(null)
  assert.notStrictEqual(back({ resume: 'a guess' }).again, client)
  assert.strictEqual(back().again, client)
})

test('signing out ends the rooms, the id and the token of who was in', async () => {
  const left = []
  const hub = createHub({
    handlers: {
      room: {
        presence: true,
        leave: (h, channel, client) => left.push([channel, client.id]),
      },
    },
    name: (user, client) => (user ? user.name : `Guest ${client.id}`),
  })
  const s = socket()
  const client = hub.connect(s)
  const other = socket()
  join(hub, hub.connect(other), 'room:A')
  hub.identify(client, susan)
  join(hub, client, 'room:A')
  const { id, resume } = client
  s.got.splice(0)
  hub.identify(client, null)

  assert.deepStrictEqual(left, [['room:A', id]])
  assert.strictEqual(other.last('presence').payload.people.length, 1)
  assert.notStrictEqual(client.id, id)
  assert.strictEqual(hub.clients.get(client.id), client)
  assert.strictEqual(hub.clients.has(id), false)
  assert.deepStrictEqual(
    s.got.map((m) => m.type),
    ['hello', 'identity']
  )
  assert.deepStrictEqual(s.last('hello').payload, {
    id: client.id,
    name: `Guest ${client.id}`,
    resume: client.resume,
    channels: [],
  })
  hub.broadcast('room:A', 'secret', {})
  assert.strictEqual(s.last('secret'), undefined)
  // The token from before is nobody's.
  assert.notStrictEqual(hub.connect(socket(), { resume }), client)
})

test('another account or a lost role ends the rooms; the same one does not', () => {
  const hub = createHub({ handlers: { room: {} } })
  const client = hub.connect(socket())
  const inRoom = () => client.channels.has('room:A')
  join(hub, client, 'room:A')
  // Signing in, being checked again and gaining a role keep them.
  for (const user of [
    susan,
    susan,
    { ...susan, roles: ['member', 'editor'] },
  ]) {
    hub.identify(client, user)
    assert.strictEqual(inRoom(), true)
  }
  hub.identify(client, susan)
  assert.strictEqual(inRoom(), false)
  join(hub, client, 'room:A')
  hub.identify(client, { ...susan, sub: 8 })
  assert.strictEqual(inRoom(), false)
})

test('one who signs out while a join is decided is not let in by it', async () => {
  let answer
  const hub = createHub({
    handlers: {
      room: { authorize: () => new Promise((resolve) => (answer = resolve)) },
    },
  })
  const client = hub.connect(socket())
  hub.identify(client, susan)
  const joining = join(hub, client, 'room:A')
  await Promise.resolve()
  hub.identify(client, null)
  answer(true)
  await joining
  assert.strictEqual(client.channels.size, 0)
  assert.strictEqual(hub.channels.size, 0)
})

test("a reload's old socket closing late leaves the resumed one live", () => {
  const hub = createHub()
  const first = socket()
  const client = hub.connect(first)
  const { resume } = first.last('hello').payload
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'page:/en' }))
  // The new socket resumes before the old one's close arrives.
  const second = socket()
  hub.connect(second, { resume })
  hub.disconnect(client, first)
  assert.strictEqual(client.send, second)
  assert.strictEqual(hub.presence('page:/en').length, 1)
})

test('a message to a channel not joined is refused', () => {
  const hub = createHub({
    handlers: { room: { message: () => assert.fail('reached the handler') } },
  })
  const a = socket()
  const ca = hub.connect(a)
  hub.receive(
    ca,
    JSON.stringify({
      type: 'tick',
      channel: 'room:ABCD',
      payload: { index: 0 },
    })
  )
  assert.match(a.last('error').payload.message, /Join/)
})

/** A UUID that ends in `n`. */
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const settled = () => new Promise((resolve) => setImmediate(resolve))

/**
 * A hub where a resource's tag is `node:<n>`, and who may read it is asked.
 */
const purging = ({ may = () => true, ...options } = {}) => {
  let time = 1000
  const readTag = jest.fn(async ({ id }, client) => {
    const n = Number(id.slice(-12))
    return may(n, client) ? `node:${n}` : null
  })
  const hub = createHub({ readTag, now: () => time, ...options })
  const visit = (user) => {
    const send = socket()
    const client = hub.connect(send)
    if (user) hub.identify(client, user)
    const show = (...ns) => {
      hub.receive(
        client,
        JSON.stringify({
          type: 'shows',
          payload: { resources: ns.map((n) => ['node--topic', uuid(n)]) },
        })
      )
      return settled()
    }
    /** The tags it heard of, by message, since the last look. */
    const heard = () =>
      send.got
        .splice(0)
        .filter((m) => m.type === 'content:changed')
        .map((m) => m.payload.tags)
    return { client, show, heard, send }
  }
  const purge = (...tags) => hub.everyone('content:changed', { tags })
  const pass = (ms) => (time += ms)
  return { hub, visit, purge, pass, readTag }
}

test('a purge names nothing to a client that may not read it', async () => {
  const { visit, purge } = purging({ may: (n, { signedIn }) => signedIn })
  const member = visit(ed)
  const visitor = visit()
  const silent = visit(ed)
  await member.show(23)
  // A guess at what there is gets no answer, and no sign of a refusal.
  await visitor.show(23)
  purge('node:23', 'node:24', 'config:core.extension')
  assert.deepStrictEqual(member.heard(), [['node:23']])
  assert.deepStrictEqual(visitor.heard(), [])
  assert.deepStrictEqual(silent.heard(), [])
  assert.strictEqual(visitor.send.last('error'), undefined)
})

test('without a way to check, only that a listing changed is told', async () => {
  const { visit, purge } = purging({ readTag: undefined })
  const visitor = visit()
  await visitor.show(23)
  purge('node:23')
  assert.deepStrictEqual(visitor.heard(), [])
  // Not which listing, as the tag names a type and a bundle.
  purge('node:23', 'node_list', 'node_list:topic')
  purge('config:views.view.topics')
  purge('config:system.menu.main')
  purge('menu_link_content:4')
  assert.deepStrictEqual(visitor.heard(), Array(4).fill(['_list']))
  // A purge that says nothing gives nothing away.
  purge()
  assert.deepStrictEqual(visitor.heard(), [[]])
})

test('a client is told once for each check, so lost access is noticed', async () => {
  let open = true
  const { visit, purge, pass } = purging({ may: () => open })
  const reader = visit()
  await reader.show(23)
  open = false
  // It could read this until now, and has to fetch it again.
  purge('node:23')
  assert.deepStrictEqual(reader.heard(), [['node:23']])
  pass(1000)
  await reader.show(23)
  purge('node:23')
  assert.deepStrictEqual(reader.heard(), [])
})

test('a refused check ends what an earlier one allowed', async () => {
  let open = true
  const { visit, purge } = purging({ may: () => open })
  const reader = visit()
  await reader.show(23)
  open = false
  await reader.show(23)
  purge('node:23')
  assert.deepStrictEqual(reader.heard(), [])
})

test('a purge while a client is away is told once it is back', async () => {
  const { hub, visit, purge, pass } = purging()
  for (const tags of [['node:23'], []]) {
    // Long enough for the page not to hear of the purge before.
    pass(20000)
    const page = visit()
    await page.show(23)
    hub.disconnect(page.client)
    purge(...tags)
    const back = socket()
    hub.connect(back, { resume: page.client.resume })
    await page.show(23)
    const change = back.last('content:changed')
    assert.deepStrictEqual(change && change.payload.tags, tags)
  }
})

test('one who was away hears of all of it, once, and nobody else does', async () => {
  const { hub, visit, purge, pass } = purging()
  const away = async (...tags) => {
    const page = visit()
    await page.show(23)
    hub.disconnect(page.client)
    pass(5000)
    purge(...tags)
    pass(50000)
    const back = socket()
    hub.connect(back, { resume: page.client.resume })
    await page.show(23)
    await page.show(23)
    const heard = back.got
      .filter(({ type }) => type === 'content:changed')
      .map(({ payload }) => payload.tags)
    pass(100000)
    return heard
  }
  assert.deepStrictEqual(await away('node:23'), [['node:23']])
  assert.deepStrictEqual(await away('node_list'), [['_list']])
  assert.deepStrictEqual(await away(), [[]])
  assert.deepStrictEqual(await away('node:9'), [])

  // A page that opens now has what Drupal says now.
  purge('node:23')
  pass(25000)
  const fresh = visit()
  await fresh.show(23)
  assert.deepStrictEqual(fresh.heard(), [])
})

/** A page's life on a hub: it says it is there, shows 23, and drops. */
const dropping = async (options) => {
  const { hub, visit, purge, pass } = purging(options)
  const page = visit()
  await page.show(23)
  const back = () => {
    const send = socket()
    hub.connect(send, { resume: page.client.resume })
    return send
  }
  const told = (send) =>
    send.got
      .filter(({ type }) => type === 'content:changed')
      .map(({ payload }) => payload.tags)
  return { hub, page, purge, pass, back, told }
}

test('one whose old socket was dead hears what was sent to it', async () => {
  for (const [tags, heard] of [
    [['node:23'], ['node:23']],
    [['node_list'], ['_list']],
    [[], []],
  ]) {
    // The hub still has the old socket, or has just closed it for its silence.
    for (const closed of [false, true]) {
      const { hub, page, purge, pass, back, told } = await dropping()
      pass(6000)
      purge(...tags)
      pass(25000)
      if (closed) hub.disconnect(page.client)
      const send = back()
      await page.show(23)
      await page.show(23)
      assert.deepStrictEqual(told(send), [heard])
    }
  }
})

test('one who answered since is not told again', async () => {
  const { hub, page, purge, pass, back, told } = await dropping()
  pass(6000)
  purge('node:23')
  pass(1000)
  hub.alive(page.client)
  pass(1000)
  const send = back()
  await page.show(23)
  assert.deepStrictEqual(told(send), [])
})

test('one who drops again before it says what it shows hears of all of it', async () => {
  const { hub, page, purge, pass, back, told } = await dropping()
  hub.disconnect(page.client)
  pass(5000)
  purge('node:23')
  pass(15000)
  back()
  pass(1000)
  hub.disconnect(page.client)
  pass(4000)
  const send = back()
  await page.show(23)
  assert.deepStrictEqual(told(send), [['node:23']])
})

test('one who drops as it is told hears of it once it is back', async () => {
  for (const tags of [['node:23'], ['node_list'], []]) {
    const { hub, page, purge, pass, back, told } = await dropping()
    hub.disconnect(page.client)
    pass(5000)
    purge(...tags)
    pass(15000)
    const lost = back()
    if (tags[0] === 'node:23') await page.show(23)
    const said = told(lost)
    assert.strictEqual(said.length, 1)
    pass(1000)
    hub.disconnect(page.client)
    pass(4000)
    const send = back()
    await page.show(23)
    assert.deepStrictEqual(told(send), said)
  }
})

test('a purge is remembered for as long as a socket may be dead unseen', async () => {
  const { hub, page, purge, pass, back, told } = await dropping({
    silentMs: 90 * 1000,
  })
  pass(1000)
  purge('node:23')
  pass(89000)
  hub.disconnect(page.client)
  pass(59000)
  purge('node:9')
  const send = back()
  await page.show(23)
  assert.deepStrictEqual(told(send), [['node:23']])
})

test('a purge during a check that ends while a client is away is told too', async () => {
  const { hub, visit, purge } = purging()
  const page = visit()
  const checked = page.show(23)
  hub.disconnect(page.client)
  purge('node:23')
  await checked
  const back = socket()
  hub.connect(back, { resume: page.client.resume })
  await page.show(23)
  const change = back.last('content:changed')
  assert.deepStrictEqual(change && change.payload.tags, ['node:23'])
})

test('another reader on the socket does not get what the last one had', async () => {
  const { hub, visit, purge } = purging({ may: (n, { signedIn }) => signedIn })
  const page = visit(ed)
  await page.show(23)
  // One check is still under way when they sign out.
  const late = page.show(24)
  hub.identify(page.client, null)
  await late
  purge('node:23', 'node:24')
  assert.deepStrictEqual(page.heard(), [])

  // A new socket for the same client starts with nothing as well.
  hub.identify(page.client, ed)
  await page.show(23)
  const again = socket()
  hub.connect(again, { resume: page.client.resume })
  purge('node:23')
  assert.strictEqual(again.last('content:changed'), undefined)
})

test('a purge during the check, or just before it, is told after it', async () => {
  const { visit, purge, pass } = purging()
  const page = visit()
  const checked = page.show(1)
  purge('node:1')
  assert.deepStrictEqual(page.heard(), [])
  await checked
  assert.deepStrictEqual(page.heard(), [['node:1']])
  // It shows it again: the same purge is not told twice, the next one is.
  await page.show(1)
  assert.deepStrictEqual(page.heard(), [])
  pass(1)
  purge('node:1')
  assert.deepStrictEqual(page.heard(), [['node:1']])

  // A page that opens a little later may have been made from the old content.
  pass(5000)
  const late = visit()
  await late.show(1)
  assert.deepStrictEqual(late.heard(), [['node:1']])
  pass(20000)
  const later = visit()
  await later.show(1)
  assert.deepStrictEqual(later.heard(), [])
  // In time the hub forgets.
  pass(130000)
  purge('node:9')
  assert.deepStrictEqual([...page.client.heard.keys()], [])
})

test('what a client says it shows is bounded, and only resources', async () => {
  const log = jest.fn()
  const { hub, visit, purge, pass, readTag } = purging({ log })
  const { client, show, heard } = visit()
  const say = (resources) =>
    hub.receive(
      client,
      JSON.stringify({ type: 'shows', payload: { resources } })
    )
  say('node')
  say([
    'node',
    null,
    ['node--topic', '../../user/user'],
    ['node/../user', uuid(1)],
    ['node--topic'],
  ])
  await settled()
  assert.strictEqual(readTag.mock.calls.length, 0)

  const range = (from, n) => Array.from({ length: n }, (_, i) => from + i)
  await show(...range(0, 60))
  assert.strictEqual(readTag.mock.calls.length, 50)
  for (let i = 1; i < 14; i++) await show(...range(i * 50, 50))
  assert.strictEqual(readTag.mock.calls.length, 600)
  assert.strictEqual(client.reads.size, 500)
  pass(60000)
  await show(1)
  assert.strictEqual(readTag.mock.calls.length, 601)

  readTag.mockImplementationOnce(() => {
    throw new Error('no')
  })
  readTag.mockImplementationOnce(() => Promise.reject())
  await show(700)
  await show(701)
  expect(log.mock.calls).toEqual([
    ['readTag failed: no'],
    ['readTag failed: undefined'],
  ])
  purge('node:700', 'node:701')
  assert.deepStrictEqual(heard(), [])
})

test('any other message to everyone is as it was', () => {
  const hub = createHub()
  const a = socket()
  hub.connect(a)
  hub.everyone('closing', { tags: ['node:5'] })
  hub.everyone('content:changed')
  assert.deepStrictEqual(a.last('closing').payload.tags, ['node:5'])
  assert.deepStrictEqual(a.last('content:changed').payload.tags, [])
})

test('a channel of a kind nobody registered is refused', () => {
  const hub = createHub({ handlers: { room: {} } })
  const a = socket()
  const client = hub.connect(a)
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'evil:x' }))
  assert.strictEqual(a.last('error').payload.message, 'No such channel.')
  assert.strictEqual(client.channels.size, 0)
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'room:AB' }))
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'page:/x' }))
  assert.deepStrictEqual([...client.channels], ['room:AB', 'page:/x'])
})

test('a handler hears joins, leaves, resumes and messages', () => {
  jest.useFakeTimers()
  const calls = []
  const room = {
    join: (hub, channel, client) => calls.push(['join', channel, client.id]),
    leave: (hub, channel, client) => calls.push(['leave', channel, client.id]),
    resume: (hub, channel, client) =>
      calls.push(['resume', channel, client.id]),
    message: (hub, channel, client, type, payload) =>
      calls.push(['message', type, payload]),
  }
  const hub = createHub({ handlers: { room, quiet: {} } })
  const a = socket()
  const client = hub.connect(a)
  hub.identify(client, ed)
  assert.strictEqual(client.name, 'ed')
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'room:AB' }))
  hub.receive(
    client,
    JSON.stringify({ type: 'go', channel: 'room:AB', payload: { n: 1 } })
  )
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'quiet:AB' }))
  hub.receive(client, JSON.stringify({ type: 'go', channel: 'quiet:AB' }))
  assert.strictEqual(
    a.last('error').payload.message,
    'That channel takes no messages.'
  )
  hub.receive(client, JSON.stringify({ type: 'leave', channel: 'quiet:AB' }))
  hub.receive(client, JSON.stringify({ type: 'leave', channel: 'quiet:AB' }))

  // A dropped socket resumes as who it was.
  hub.disconnect(client)
  const b = socket()
  const again = hub.connect(b, { resume: client.resume, user: ed })
  assert.strictEqual(again, client)
  assert.strictEqual(again.name, 'ed')
  assert.strictEqual(b.last('hello').payload.name, 'ed')

  // Gone for good: it leaves every channel.
  hub.disconnect(again)
  jest.advanceTimersByTime(60 * 1000)
  assert.strictEqual(hub.clients.size, 0)
  assert.deepStrictEqual(calls, [
    ['join', 'room:AB', client.id],
    ['message', 'go', { n: 1 }],
    ['resume', 'room:AB', client.id],
    ['leave', 'room:AB', client.id],
  ])
  jest.useRealTimers()
})

test('signing out forgets the user; garbage and pings get answers', () => {
  const hub = createHub()
  const a = socket()
  const client = hub.connect(a)
  hub.identify(client, ed)
  assert.deepStrictEqual(a.last('identity').payload, {
    id: client.id,
    name: 'ed',
    signedIn: true,
    roles: ['content_editor'],
  })
  hub.identify(client, null)
  assert.deepStrictEqual(a.last('identity').payload, {
    id: client.id,
    name: null,
    signedIn: false,
    roles: [],
  })

  hub.receive(client, 'garbage')
  assert.strictEqual(
    a.last('error').payload.message,
    'That message was not understood.'
  )
  hub.receive(client, JSON.stringify({ type: 'ping' }))
  assert.ok(a.last('pong'))
})

test('a client may be in only so many channels', () => {
  const hub = createHub()
  const a = socket()
  const client = hub.connect(a)
  for (let i = 0; i < MAX_CHANNELS; i++)
    hub.receive(client, JSON.stringify({ type: 'join', channel: `page:/${i}` }))
  hub.receive(client, JSON.stringify({ type: 'join', channel: 'page:/more' }))
  assert.strictEqual(a.last('error').payload.message, 'Too many channels.')
  assert.strictEqual(client.channels.size, MAX_CHANNELS)
  // Joining one it is already in, with a new activity, is still fine.
  join(hub, client, 'page:/0', { activity: 'editing' })
  assert.strictEqual(client.channels.size, MAX_CHANNELS)
})

test('joins that wait for an answer count towards the limit too', async () => {
  const hub = createHub({ handlers: { room: { authorize: () => true } } })
  const a = socket()
  const client = hub.connect(a)
  const joins = Array.from({ length: MAX_CHANNELS + 1 }, (_, i) =>
    hub.receive(client, JSON.stringify({ type: 'join', channel: `room:${i}` }))
  )
  await Promise.all(joins)
  assert.strictEqual(client.channels.size, MAX_CHANNELS)
  assert.strictEqual(a.last('error').payload.message, 'Too many channels.')
})

test('a retaining kind replays its latest state to whoever joins', () => {
  const display = {
    retain: true,
    join: (h, channel, client) => h.send(client, 'welcome', channel, {}),
    message: (h, channel, client, type, payload) =>
      h.broadcast(channel, type, payload),
  }
  const hub = createHub({
    handlers: {
      display,
      live: { ...display, retain: ['state'] },
      room: { message: display.message },
    },
  })
  const editor = hub.connect(socket())
  for (const channel of ['display:a', 'live:a', 'room:a']) {
    join(hub, editor, channel)
    for (const [type, n] of [
      ['state', 1],
      ['state', 2],
      ['tick', 3],
    ])
      hub.receive(editor, JSON.stringify({ type, channel, payload: { n } }))
  }

  const late = socket()
  const viewer = hub.connect(late)
  const heard = (channel) =>
    late.got
      .filter((m) => m.channel === channel && m.type !== 'presence')
      .map((m) => [m.type, m.payload.n])
  join(hub, viewer, 'display:a')
  join(hub, viewer, 'live:a')
  join(hub, viewer, 'room:a')
  assert.deepStrictEqual(heard('display:a'), [
    ['welcome', undefined],
    ['state', 2],
    ['tick', 3],
  ])
  assert.deepStrictEqual(heard('live:a'), [
    ['welcome', undefined],
    ['state', 2],
  ])
  assert.deepStrictEqual(heard('room:a'), [])

  // Empty, it forgets.
  for (const client of [editor, viewer]) {
    hub.receive(client, JSON.stringify({ type: 'leave', channel: 'display:a' }))
  }
  const again = socket()
  join(hub, hub.connect(again), 'display:a')
  assert.deepStrictEqual(
    again.got.filter((m) => m.channel === 'display:a').map((m) => m.type),
    ['welcome']
  )
})

test('what cannot be sent does not take the place of the latest state', () => {
  const hub = createHub({ handlers: { live: { retain: true } } })
  const join = () => {
    const send = socket()
    hub.receive(
      hub.connect(send),
      JSON.stringify({ type: 'join', channel: 'live:a' })
    )
    return send
  }
  join()
  const state = { n: 1 }
  hub.broadcast('live:a', 'state', state)
  const loop = {}
  loop.self = loop
  assert.throws(() => hub.broadcast('live:a', 'state', loop))
  assert.deepStrictEqual(join().last('state').payload, { n: 1 })
  // It is what was sent, not what has become of it.
  state.n = 3
  assert.deepStrictEqual(join().last('state').payload, { n: 1 })
})

test('an account in two tabs is one person, and itself to each of them', () => {
  const hub = createHub()
  const say = (client, activity) =>
    hub.receive(
      client,
      JSON.stringify({
        type: 'join',
        channel: 'page:/x',
        payload: { activity },
      })
    )
  const tabs = [socket(), socket()]
  const clients = tabs.map((tab) => hub.connect(tab))
  clients.forEach((client) => hub.identify(client, { sub: 7, name: 'Ben' }))
  const visitor = hub.connect(socket())
  say(clients[0], '')
  say(clients[1], 'editing')
  say(visitor, '')
  tabs.forEach((tab, i) => {
    const { people } = tab.last('presence').payload
    assert.deepStrictEqual(
      people.map(({ id, name, activity }) => [id, name, activity]),
      [
        [clients[i].id, 'Ben', 'editing'],
        [visitor.id, null, ''],
      ]
    )
  })
  // Accounts without a `sub` can't be told to be one.
  clients.forEach((client) => hub.identify(client, { name: 'Ben' }))
  clients.forEach((client) => say(client, ''))
  assert.strictEqual(hub.presence('page:/x').length, 3)
})

test('a kind that every object has a property for is no channel', () => {
  const hub = createHub()
  const a = socket()
  const client = hub.connect(a)
  hub.receive(client, '{"type":"join","channel":"constructor:x"}')
  assert.strictEqual(a.last('error').payload.message, 'No such channel.')
})

test('a leave from one who is not there runs nothing', () => {
  const left = []
  const hub = createHub({
    handlers: { room: { leave: (h, channel) => left.push(channel) } },
  })
  const client = hub.connect(socket())
  hub.receive(client, '{"type":"leave","channel":"room:a"}')
  assert.deepStrictEqual(left, [])
})

test('a join hook has what the client sent, and a crowd of messages waits', async () => {
  const joined = []
  let admit
  const hub = createHub({
    handlers: {
      room: {
        authorize: () => new Promise((resolve) => (admit = resolve)),
        join: (h, channel, client, payload) => joined.push(payload.seat),
      },
    },
  })
  const a = socket()
  const client = hub.connect(a)
  const done = hub.receive(
    client,
    '{"type":"join","channel":"room:a","payload":{"seat":4}}'
  )
  for (let i = 0; i < 21; i++)
    hub.receive(client, '{"type":"wave","channel":"room:a"}')
  assert.strictEqual(a.last('error').payload.message, 'Too many messages.')
  await Promise.resolve()
  admit(true)
  await done
  assert.deepStrictEqual(joined, [4])
})

test('a mapped tag changes the types it is for, and is not told', async () => {
  const hub = createHub({
    readTag: async ({ type }) => (type === 'order--default' ? true : 'node:1'),
    tags: {
      commerce_order: ['order--default'],
      'shop:stock': ['node--product'],
    },
  })
  const id = '00000000-0000-4000-8000-000000000001'
  const a = socket()
  const client = hub.connect(a)
  const shows = () =>
    hub.receive(
      client,
      JSON.stringify({
        type: 'shows',
        payload: {
          resources: [
            ['order--default', id],
            ['node--product', id],
          ],
        },
      })
    )
  const heard = (...tags) => {
    a.got.length = 0
    hub.changed(tags)
    const last = a.last('content:changed')
    return last && [last.payload.tags, last.payload.resources]
  }
  await shows()
  assert.strictEqual(heard('commerce_order_item:7'), undefined)
  assert.deepStrictEqual(heard('commerce_order:7'), [
    [],
    [['order--default', id]],
  ])
  assert.deepStrictEqual(heard('shop:stock'), [
    ['node:1'],
    [['node--product', id]],
  ])
  // A page that says just afterwards what it shows is told once.
  a.got.length = 0
  hub.changed([])
  await shows()
  assert.strictEqual(a.got.length, 1)
  const late = socket()
  const other = hub.connect(late)
  await hub.receive(
    other,
    JSON.stringify({
      type: 'shows',
      payload: { resources: [['order--default', id]] },
    })
  )
  assert.deepStrictEqual(late.last('content:changed').payload.resources, [
    ['order--default', id],
  ])
})

test('a purge is told to readTag too, which may be keeping answers', () => {
  const readTag = Object.assign(() => null, { purged: jest.fn() })
  createHub({ readTag }).changed(['node:1'])
  expect(readTag.purged).toHaveBeenCalledWith(['node:1'])
})
