/**
 * @jest-environment node
 */
const { createHub } = require('../src/server/hub')
const { createLive } = require('../src/server/live')
const {
  createRooms,
  roomCode,
  isCode,
  CODE_CHARS,
} = require('../src/server/rooms')

/** A client socket stand-in that keeps what it is sent. */
const socket = () => {
  const got = []
  const send = (data) => got.push(JSON.parse(data))
  send.got = got
  send.last = (type) => [...got].reverse().find((m) => m.type === type)
  return send
}

const say = (hub, client, type, channel, payload) =>
  hub.receive(client, JSON.stringify({ type, channel, payload }))

describe('codes', () => {
  test('a code is short, unambiguous and free', () => {
    const taken = new Set()
    for (let i = 0; i < 50; i++) taken.add(roomCode(taken))
    expect(taken.size).toBe(50)
    for (const code of taken) expect(isCode(code)).toBe(true)
    expect(isCode('AB1D')).toBe(false)
    expect(isCode('ABCDE')).toBe(false)
    expect(isCode('ABCDEF', 6)).toBe(true)
    expect(isCode(4)).toBe(false)
    expect(CODE_CHARS).not.toMatch(/[01IO]/)
  })

  test('a code is taken from the random source given', () => {
    expect(roomCode(new Set(), 3, () => 0)).toBe('AAA')
    expect(() => roomCode(new Set(['AAA']), 3, () => 0)).toThrow(
      'No free room code'
    )
  })
})

describe('createRooms', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  test('the defaults: four-character codes, no secret, a quiet log', () => {
    const rooms = createRooms()
    const room = rooms.open()
    expect(rooms.isCode(room.code)).toBe(true)
    expect(room.secret).toBe(null)
    expect(rooms.end(room.code)).toBe(true)
  })

  const setup = (options = {}, hooks = {}) => {
    const log = []
    const rooms = createRooms({
      secrets: true,
      log: (m) => log.push(m),
      ...options,
    })
    const hub = createHub({ handlers: { room: rooms.handler(hooks) } })
    return { rooms, hub, log }
  }

  test('leaving hooks run for the members of a room that ends', async () => {
    const live = createLive()
    const left = []
    const { rooms, hub } = setup(
      { secrets: false, emptyMs: 1000 },
      live.handler({
        join: (hub, channel) =>
          live.follow(channel, { tags: ['x'], read: () => null }),
        leave: (hub, channel, client, room) => left.push(room.code),
      })
    )
    const { code } = rooms.open()
    const channel = `room:${code}`
    await say(hub, hub.connect(socket()), 'join', channel)
    expect(live.following(channel)).toBe(true)
    expect(rooms.end(code)).toBe(true)
    expect(left).toEqual([code])
    expect(live.following(channel)).toBe(false)
    expect(rooms.has(code)).toBe(false)
    // No timer is left to end the next room with this code.
    expect(jest.getTimerCount()).toBe(0)
  })

  test('one let in as the room ends is not left in its channel', async () => {
    const { rooms, hub } = setup({ secrets: false })
    const { code } = rooms.open()
    const guest = socket()
    const joining = say(hub, hub.connect(guest), 'join', `room:${code}`)
    // After the handler has let them in, and before they are a member.
    await Promise.resolve()
    rooms.end(code)
    await joining
    expect(hub.members(`room:${code}`)).toHaveLength(0)
    expect(guest.last('ended').payload).toEqual({ code })
  })

  test('a room is created on new, joined by code and secret, and ends when empty', async () => {
    const seen = []
    const { rooms, hub, log } = setup(
      { emptyMs: 1000 },
      {
        create: (hub, client, payload) => ({ title: payload.title }),
        join: (hub, channel, client, payload, room) =>
          seen.push(['join', room.data.title]),
        leave: (hub, channel, client, room) => seen.push(['leave', room.code]),
        message: (hub, channel, client, type, payload, room) =>
          hub.broadcast(channel, type, { ...payload, code: room.code }),
      }
    )
    const host = socket()
    const guest = socket()
    const ch = hub.connect(host)
    const cg = hub.connect(guest)
    await say(hub, ch, 'join', 'room:new')
    await say(hub, ch, 'wave', 'room:new')
    expect(host.last('error').payload.message).toBe('Create a room first.')
    await say(hub, ch, 'create', 'room:new', { title: 'Borscht' })
    const { code, secret } = host.last('created').payload
    expect(rooms.isCode(code)).toBe(true)
    expect(secret).toHaveLength(24)
    expect(rooms.get(code).data).toEqual({ title: 'Borscht' })
    expect(rooms.codes()).toEqual([code])
    expect(rooms.size).toBe(1)
    expect(log[0]).toBe(`room ${code} opened by ${ch.id}`)

    // The code alone does not admit; the code and the secret do.
    await say(hub, cg, 'join', `room:${code}`, { secret: 'no' })
    expect(guest.last('error').payload.message).toBe('Not allowed.')
    await say(hub, cg, 'join', `room:ZZZZ`, { secret })
    expect(hub.members(`room:${code}`)).toHaveLength(0)
    await say(hub, ch, 'join', `room:${code}`, { secret })
    await say(hub, cg, 'join', `room:${code}`, { secret })
    expect(hub.members(`room:${code}`)).toHaveLength(2)
    expect(seen).toEqual([
      ['join', 'Borscht'],
      ['join', 'Borscht'],
    ])
    await say(hub, cg, 'wave', `room:${code}`, { from: 'g' })
    expect(host.last('wave').payload).toEqual({ from: 'g', code })

    // Empty for a while, and the room ends; a return in time keeps it.
    await say(hub, cg, 'leave', `room:${code}`)
    await say(hub, ch, 'leave', `room:${code}`)
    expect(seen.slice(2)).toEqual([
      ['leave', code],
      ['leave', code],
    ])
    jest.advanceTimersByTime(500)
    await say(hub, ch, 'join', `room:${code}`, { secret })
    jest.advanceTimersByTime(1000)
    expect(rooms.has(code)).toBe(true)
    await say(hub, ch, 'leave', `room:${code}`)
    jest.advanceTimersByTime(1000)
    expect(rooms.has(code)).toBe(false)
    expect(log[log.length - 1]).toBe(`room ${code} ended`)
  })

  test('a room nobody joins in time ends, and an ended one tells its members', async () => {
    const { rooms, hub } = setup({ unjoinedMs: 1000, secrets: false })
    const a = socket()
    const ca = hub.connect(a)
    const idle = rooms.open()
    jest.advanceTimersByTime(1000)
    expect(rooms.has(idle.code)).toBe(false)
    expect(rooms.end(idle.code)).toBe(false)

    const room = rooms.open()
    expect(room.secret).toBe(null)
    await say(hub, ca, 'join', `room:${room.code}`)
    jest.advanceTimersByTime(1000)
    expect(rooms.has(room.code)).toBe(true)
    expect(rooms.end(room.code)).toBe(true)
    expect(a.last('ended').payload).toEqual({ code: room.code })
    // Nobody is left to hear the next room with that code.
    expect(hub.members(`room:${room.code}`)).toHaveLength(0)
    await say(hub, ca, 'wave', `room:${room.code}`)
    expect(a.last('error').payload.message).toBe('Join the channel first.')

    // Without a create hook a room holds no data; one that ends between
    // the join's authorize and its admit is not joined.
    await say(hub, ca, 'join', 'room:new')
    await say(hub, ca, 'create', 'room:new')
    const { code } = a.last('created').payload
    expect(rooms.get(code).data).toEqual({})
    const joining = say(hub, ca, 'join', `room:${code}`)
    await Promise.resolve()
    rooms.end(code)
    await joining
    expect(rooms.has(code)).toBe(false)
    await say(hub, ca, 'wave', `room:${code}`)
    expect(a.last('error').payload.message).toBe('Join the channel first.')

    // One who was never in a room does not decide how long it waits.
    const waiting = rooms.open()
    await say(hub, ca, 'leave', `room:${waiting.code}`)
    jest.advanceTimersByTime(999)
    expect(rooms.has(waiting.code)).toBe(true)
  })

  test('a full registry, a failing create and an unknown message are told', async () => {
    const { hub } = setup(
      { max: 1 },
      {
        create: (hub, client, { bad }) => {
          if (bad) throw new Error('No title.')
          return {}
        },
      }
    )
    const a = socket()
    const ca = hub.connect(a)
    await say(hub, ca, 'join', 'room:new')
    await say(hub, ca, 'create', 'room:new', { bad: true })
    expect(a.last('error').payload.message).toBe('No title.')
    await say(hub, ca, 'create', 'room:new', {})
    const { code, secret } = a.last('created').payload
    await say(hub, ca, 'create', 'room:new', {})
    expect(a.last('error').payload.message).toBe('Too many rooms are open.')
    await say(hub, ca, 'join', `room:${code}`, { secret })
    await say(hub, ca, 'wave', `room:${code}`)
    expect(a.last('error').payload.message).toBe('The room does not know that.')
  })

  test('a resume reaches the hook with the room, and other hooks pass through', async () => {
    const resumed = []
    const { rooms, hub } = setup(
      { secrets: false },
      {
        resume: (hub, channel, client, room) => resumed.push(room.code),
        presence: true,
        retain: ['state'],
      }
    )
    const handler = hub.channels && rooms.handler({ presence: true })
    expect(handler.presence).toBe(true)
    const a = socket()
    const ca = hub.connect(a)
    const room = rooms.open()
    await say(hub, ca, 'join', `room:${room.code}`)
    expect(a.last('presence').payload.people).toHaveLength(1)
    hub.disconnect(ca)
    const b = socket()
    hub.connect(b, { resume: ca.resume })
    expect(resumed).toEqual([room.code])
    // A client in a room that ended meanwhile resumes nothing.
    rooms.end(room.code)
    hub.disconnect(ca)
    hub.connect(socket(), { resume: ca.resume })
    expect(resumed).toEqual([room.code])
  })
})
