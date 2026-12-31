/**
 * @jest-environment node
 */
const { createHub } = require('../src/server/hub')
const { createLive, matcher } = require('../src/server/live')

const socket = () => {
  const got = []
  const send = (data) => got.push(JSON.parse(data))
  send.got = got
  send.all = (type) => got.filter((m) => m.type === type)
  return send
}

const say = (hub, client, type, channel, payload) =>
  hub.receive(client, JSON.stringify({ type, channel, payload }))

test('a matcher from a list, a pattern or a function, and nothing else', () => {
  expect(matcher(['node:1'])('node:1')).toBe(true)
  expect(matcher(['node:1'])('node:2')).toBe(false)
  expect(matcher(/^node:/)('node:2')).toBe(true)
  for (const pattern of [/^node:/g, /^node:/y]) {
    const matches = matcher(pattern)
    expect(['node:2', 'node:2', 'node:2'].map(matches)).not.toContain(false)
  }
  expect(matcher((t) => t.endsWith('_list'))('node_list')).toBe(true)
  expect(() => matcher('node:1')).toThrow(TypeError)
})

test('a purge that names a followed tag reads it again and tells the channel', async () => {
  const log = []
  const live = createLive({ log: (m) => log.push(m) })
  let version = 1
  const reads = []
  const hub = createHub({
    handlers: {
      order: live.handler({
        retain: ['resource'],
        join(hub, channel) {
          if (live.following(channel)) return
          live.follow(channel, {
            tags: /^commerce_order:1$/,
            read: () => {
              reads.push(channel)
              return { state: `v${version}` }
            },
          })
          return live.push(hub, channel)
        },
      }),
    },
  })
  expect(() => live.follow('order:x', { tags: [] })).toThrow(TypeError)
  const a = socket()
  const ca = hub.connect(a)
  await say(hub, ca, 'join', 'order:1')
  await new Promise((r) => setImmediate(r))
  expect(a.all('resource').map((m) => m.payload)).toEqual([{ state: 'v1' }])

  version = 2
  hub.changed(['node:9'])
  await live.onTags(hub, ['node:9'])
  expect(reads).toHaveLength(1)
  // A purge of everything is one of this too.
  await live.onTags(hub, [])
  expect(reads).toHaveLength(2)
  hub.changed(['commerce_order:1'])
  await new Promise((r) => setImmediate(r))
  expect(a.all('resource').map((m) => m.payload)).toEqual([
    { state: 'v1' },
    { state: 'v2' },
    { state: 'v2' },
  ])

  // The latest is retained for whoever joins next.
  const b = socket()
  const cb = hub.connect(b)
  await say(hub, cb, 'join', 'order:1')
  expect(b.all('resource').map((m) => m.payload)).toEqual([{ state: 'v2' }])

  // The following goes with the last member.
  await say(hub, ca, 'leave', 'order:1')
  expect(live.following('order:1')).toBe(true)
  await say(hub, cb, 'leave', 'order:1')
  expect(live.following('order:1')).toBe(false)
  await live.push(hub, 'order:1')
  expect(reads).toHaveLength(3)
  expect(log).toEqual([])
})

test('reads of one channel do not overlap, and a failed one is logged', async () => {
  const log = []
  const live = createLive({ log: (m) => log.push(m) })
  const sent = []
  const hub = { broadcast: (channel, type, payload) => sent.push(payload) }
  let settle
  let count = 0
  live.follow('stock:1', {
    tags: ['stock'],
    type: 'stock',
    read: () =>
      new Promise((resolve) => {
        count++
        settle = () => resolve({ n: count })
      }),
  })
  const first = live.onTags(hub, ['stock'])
  const second = live.onTags(hub, ['stock', 'other'])
  const third = live.onTags(hub, ['stock'])
  expect(count).toBe(1)
  settle()
  await new Promise((r) => setImmediate(r))
  // Two purges during the read made one more, not two.
  expect(count).toBe(2)
  settle()
  await Promise.all([first, second, third])
  expect(sent).toEqual([{ n: 1 }, { n: 2 }])

  // Nothing to say, and a reader that throws.
  live.follow('stock:2', { tags: ['stock'], read: () => undefined })
  live.follow('stock:3', {
    tags: ['stock'],
    read: () => Promise.reject(new Error('down')),
  })
  live.follow('stock:4', {
    tags: ['stock'],
    read: () => {
      throw new Error('out')
    },
  })
  // Unfollowed while its read runs: nothing is sent.
  let release
  live.follow('stock:5', {
    tags: ['stock'],
    read: () => new Promise((r) => (release = r)),
  })
  const reading = live.onTags(hub, ['stock'])
  live.unfollow('stock:5')
  release({ late: true })
  settle()
  await reading
  expect(sent).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  expect(log.sort()).toEqual([
    'live stock:3 not read: down',
    'live stock:4 not read: out',
  ])
  expect(live.unfollow('stock:9')).toBe(false)
})

test('a payload that cannot be sent is logged, and the next one goes', async () => {
  const log = []
  const live = createLive({ log: (m) => log.push(m) })
  const sent = []
  const hub = {
    broadcast: (channel, type, payload) => sent.push(JSON.stringify(payload)),
  }
  const circular = {}
  circular.self = circular
  const payloads = [circular, { n: 2 }]
  live.follow('stock:1', { tags: ['stock'], read: () => payloads.shift() })
  await live.onTags(hub, ['stock'])
  await live.onTags(hub, ['stock'])
  expect(sent).toEqual(['{"n":2}'])
  expect(log).toEqual([expect.stringMatching(/^live stock:1 not sent: /)])
})

test("a site's hook that throws does not stop the reads", async () => {
  const live = createLive()
  const read = jest.fn()
  live.follow('stock:1', { tags: ['stock'], read })
  const { onTags } = live.handler({
    onTags: () => {
      throw new Error('theirs')
    },
  })
  await expect(onTags({}, ['stock'])).rejects.toThrow('theirs')
  expect(read).toHaveBeenCalledTimes(1)
})

test("the handler wrapper keeps a handler's own hooks", async () => {
  const live = createLive()
  const seen = []
  const handler = live.handler({
    presence: true,
    onTags: (hub, tags) => seen.push(['tags', tags]),
    leave: (hub, channel, client) => seen.push(['leave', client.id]),
  })
  expect(handler.presence).toBe(true)
  const hub = { members: () => [], broadcast: () => {} }
  await handler.onTags(hub, ['x'])
  handler.leave(hub, 'room:1', { id: 'c' })
  expect(seen).toEqual([
    ['tags', ['x']],
    ['leave', 'c'],
  ])
  expect(live.handler().leave(hub, 'room:1', { id: 'c' })).toBeUndefined()
  // Without a log, a failed read is still not fatal.
  live.follow('room:1', {
    tags: ['x'],
    read: () => Promise.reject(new Error()),
  })
  await live.onTags(hub, ['x'])
})
