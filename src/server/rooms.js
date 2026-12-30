/**
 * Rooms by code: a short code people share to meet in one channel, minted
 * from a secure random source, with a secret for the join when the room
 * wants one. A room nobody joins in time ends, as does one that has stood
 * empty. State lives in memory: a restart ends every room.
 */
const crypto = require('crypto')

// cspell:ignore ABCDEFGHJKLMNPQRSTUVWXYZ
/** Nothing that reads as another character. */
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** A random number in [0, 1) nobody can predict from the codes before it. */
const secureRandom = () => crypto.randomInt(2 ** 32) / 2 ** 32

/** A code of `length` characters, free in `taken`. */
function roomCode(taken, length = 4, rand = secureRandom) {
  for (let i = 0; i < 1000; i++) {
    let code = ''
    for (let j = 0; j < length; j++)
      code += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)]
    if (!taken.has(code)) return code
  }
  throw new Error('No free room code')
}

/** Whether a value is shaped like a code of `length`. */
const isCode = (value, length = 4) =>
  typeof value === 'string' &&
  value.length === length &&
  [...value].every((c) => CODE_CHARS.includes(c))

/**
 * A registry of rooms, and a handler for their channels.
 *
 * `open(data)` mints a room, `{ code, secret, data, opened }`, with a secret
 * when `secrets` is on; `get`, `has`, `end`, `codes` and `size` are what
 * they say. `handler(hooks)` is a hub handler for `kind:` channels:
 * `kind:new` takes a `create` message and answers `created` with the code
 * and the secret, and `kind:CODE` admits whoever has the code, and the
 * secret when the room has one. Each hook gets the room last:
 * `create(hub, client, payload)` returns the room's data, or throws;
 * `join` gets `(hub, channel, client, payload, room)`, `leave` and `resume`
 * get `(hub, channel, client, room)`, and `message` gets `(hub, channel, client, type, payload, room)`.
 */
function createRooms({
  kind = 'room',
  length = 4,
  secrets = false,
  max = 200,
  unjoinedMs = 10 * 60 * 1000,
  emptyMs = 15 * 60 * 1000,
  rand = secureRandom,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = () => {},
} = {}) {
  const rooms = new Map()
  const timers = new Map()
  const ending = new Set()
  let hubApi = null

  const channelOf = (code) => `${kind}:${code}`
  const codeOf = (channel) => channel.slice(kind.length + 1)

  const later = (code, ms, fn) => {
    clearTimer(timers.get(code))
    const timer = setTimer(fn, ms)
    if (timer.unref) timer.unref()
    timers.set(code, timer)
  }

  /** Ends a room: its members hear `ended` and leave, and the code is free. */
  const end = (code) => {
    const room = rooms.get(code)
    if (!room || ending.has(code)) return false
    clearTimer(timers.get(code))
    timers.delete(code)
    // The room is there until the last member is out, for their `leave`.
    ending.add(code)
    if (hubApi) {
      const channel = channelOf(code)
      hubApi.broadcast(channel, 'ended', { code })
      // Out of it, or they would hear the next room with this code.
      for (const client of hubApi.members(channel))
        hubApi.leave(client, channel)
    }
    rooms.delete(code)
    ending.delete(code)
    log(`${kind} ${code} ended`)
    return true
  }

  const open = (data = {}) => {
    if (rooms.size >= max) throw new Error(`Too many ${kind}s are open.`)
    const code = roomCode(rooms, length, rand)
    const room = {
      code,
      secret: secrets ? crypto.randomBytes(12).toString('hex') : null,
      data,
      opened: now(),
    }
    rooms.set(code, room)
    // A room set and left before anyone joins does not hold a place.
    later(code, unjoinedMs, () => {
      if (!hubApi || !hubApi.members(channelOf(code)).length) end(code)
    })
    return room
  }

  const registry = {
    kind,
    open,
    end,
    get: (code) => rooms.get(code),
    has: (code) => rooms.has(code),
    isCode: (value) => isCode(value, length),
    codes: () => [...rooms.keys()],
    get size() {
      return rooms.size
    },
  }

  const fail = (hub, client, channel, message) =>
    hub.send(client, 'error', channel, { message })

  registry.handler = ({
    create = () => ({}),
    join,
    leave,
    resume,
    message,
    ...rest
  } = {}) => ({
    ...rest,
    authorize(hub, channel, client, payload = {}) {
      hubApi = hub
      const code = codeOf(channel)
      if (code === 'new') return true
      const room = rooms.get(code)
      if (!room) return false
      return !room.secret || payload.secret === room.secret
    },
    join(hub, channel, client, payload) {
      hubApi = hub
      const code = codeOf(channel)
      if (code === 'new') return
      const room = rooms.get(code)
      // It ended once they were let in, so they missed the word of it. They
      // would be in the next room with this code, unasked.
      if (!room) {
        hub.send(client, 'ended', channel, { code })
        return hub.leave(client, channel)
      }
      clearTimer(timers.get(room.code))
      timers.delete(room.code)
      if (join) return join(hub, channel, client, payload, room)
    },
    leave(hub, channel, client) {
      hubApi = hub
      const room = rooms.get(codeOf(channel))
      if (!room) return
      // Empty for a while, and the room is over.
      if (!ending.has(room.code) && !hub.members(channel).length)
        later(room.code, emptyMs, () => {
          if (!hub.members(channel).length) end(room.code)
        })
      if (leave) return leave(hub, channel, client, room)
    },
    resume(hub, channel, client) {
      hubApi = hub
      const room = rooms.get(codeOf(channel))
      if (room && resume) return resume(hub, channel, client, room)
    },
    async message(hub, channel, client, type, payload) {
      hubApi = hub
      const code = codeOf(channel)
      if (code === 'new') {
        if (type !== 'create')
          return fail(hub, client, channel, `Create a ${kind} first.`)
        let room
        try {
          room = open(await create(hub, client, payload))
        } catch (e) {
          return fail(hub, client, channel, (e && e.message) || 'That failed.')
        }
        log(`${kind} ${room.code} opened by ${client.id}`)
        return hub.send(client, 'created', channel, {
          code: room.code,
          secret: room.secret,
        })
      }
      const room = rooms.get(code)
      if (message) return message(hub, channel, client, type, payload, room)
      return fail(hub, client, channel, `The ${kind} does not know that.`)
    },
  })

  return registry
}

module.exports = { createRooms, roomCode, isCode, CODE_CHARS }
