/**
 * @jest-environment node
 */
const { EventEmitter } = require('events')
const http = require('http')
const net = require('net')
const WebSocket = require('ws')
const {
  attachSockets,
  purgeHandler,
  readTags,
  whoIs,
  current,
} = require('../src/server')

/** A listening server with sockets attached, and a way to open clients. */
const start = async (options = {}) => {
  const server = http.createServer((req, res) => res.end('page'))
  const sockets = attachSockets(server, options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const open = (path = sockets.path, wsOptions) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, wsOptions)
      const got = []
      ws.got = got
      ws.next = (type) =>
        new Promise((done) => {
          const seen = got.find((m) => m.type === type)
          if (seen) return done(seen)
          const listener = (data) => {
            const message = JSON.parse(data)
            if (message.type === type) {
              ws.off('message', listener)
              done(message)
            }
          }
          ws.on('message', listener)
        })
      ws.on('message', (data) => got.push(JSON.parse(data)))
      ws.on('open', () => resolve(ws))
      ws.on('error', reject)
    })
  const stop = () => new Promise((resolve) => server.close(resolve))
  return { server, sockets, open, stop, port }
}

describe('attachSockets', () => {
  test('a client gets an identity and hears content changes', async () => {
    const log = jest.fn()
    const { sockets, open, stop } = await start({ log })
    expect(log).toHaveBeenCalledWith('sockets on /_sockets')
    expect(current()).toBe(sockets)
    const ws = await open()
    const hello = await ws.next('hello')
    expect(hello.payload.id).toHaveLength(12)

    sockets.contentChanged(['node:1', 'node_list'])
    const change = await ws.next('content:changed')
    expect(change.payload.tags).toEqual(['_list'])
    expect(change.payload.at).toBeGreaterThan(0)
    sockets.contentChanged()
    ws.close()
    await stop()
    expect(current()).toBe(null)
  })

  test('a purge reaches a handler that listens for tags', async () => {
    const heard = []
    const { sockets, stop } = await start({
      handlers: { order: { onTags: (hub, tags) => heard.push(tags) } },
    })
    sockets.contentChanged(['commerce_order:1'])
    expect(heard).toEqual([['commerce_order:1']])
    await stop()
  })

  test('presence on a page channel reaches its members', async () => {
    const { open, stop } = await start()
    const a = await open()
    const b = await open()
    await Promise.all([a.next('hello'), b.next('hello')])
    a.send(JSON.stringify({ type: 'join', channel: 'page:/en' }))
    await a.next('presence')
    b.send(JSON.stringify({ type: 'join', channel: 'page:/en' }))
    const seen = await b.next('presence')
    expect(seen.payload.people).toHaveLength(2)
    a.close()
    b.close()
    await stop()
  })

  test('an upgrade on another path is left to whoever else listens', async () => {
    const { server, open, stop } = await start({ path: '/_live' })
    const other = jest.fn((req, socket) => socket.destroy())
    server.on('upgrade', other)
    await expect(open('/elsewhere')).rejects.toThrow()
    expect(other).toHaveBeenCalled()
    const ws = await open('/_live')
    await ws.next('hello')
    ws.close()
    await stop()
  })

  /** Send a raw upgrade request: the client, and the server's end of it. */
  const upgrade = async ({ server, port }, path) => {
    const taken = new Promise((resolve) =>
      server.once('upgrade', (req, socket) => resolve(socket))
    )
    const client = net.connect(port, '127.0.0.1')
    client.on('error', () => {})
    client.write(
      `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`
    )
    return { client, socket: await taken }
  }

  test('a refused upgrade is closed, though the client keeps its side open', async () => {
    const site = await start({ origins: ['https://a.test'], maxPerAddress: 0 })
    const refused = async (origin) => {
      const taken = new Promise((resolve) =>
        site.server.once('upgrade', (req, socket) => resolve(socket))
      )
      const client = net.connect({
        port: site.port,
        host: '127.0.0.1',
        allowHalfOpen: true,
      })
      let answer = ''
      client.on('data', (data) => (answer += data))
      client.on('error', () => {})
      client.write(
        `GET /_sockets HTTP/1.1\r\nHost: localhost\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`
      )
      const socket = await taken
      await new Promise((resolve) => client.on('end', resolve))
      while (!socket.destroyed) await new Promise(setImmediate)
      client.destroy()
      return answer
    }
    expect(await refused('https://b.test')).toMatch(/^HTTP\/1.1 403 /)
    expect(await refused('https://a.test')).toMatch(/^HTTP\/1.1 429 /)
    await site.stop()
  })

  test('a refused upgrade that cannot be answered is closed all the same', async () => {
    const { server, stop } = await start({ maxPerAddress: 0 })
    jest.useFakeTimers()
    const socket = new EventEmitter()
    socket.end = jest.fn()
    socket.destroy = jest.fn()
    server.emit('upgrade', { url: '/_sockets', headers: {}, socket }, socket)
    expect(socket.end).toHaveBeenCalled()
    expect(socket.destroy).not.toHaveBeenCalled()
    jest.advanceTimersByTime(5000)
    jest.useRealTimers()
    expect(socket.destroy).toHaveBeenCalled()
    await stop()
  })

  test('a repeated token does not put off the next check of it', async () => {
    let known = true
    const { open, stop } = await start({
      whoIs: async () => (known ? { sub: '1' } : null),
      recheckMs: 100,
    })
    const ws = await open()
    const auth = JSON.stringify({ type: 'auth', payload: { token: 'mine' } })
    ws.send(auth)
    await ws.next('identity')
    known = false
    const repeat = setInterval(() => ws.send(auth), 30)
    const signedOut = () =>
      ws.got.some((m) => m.type === 'identity' && !m.payload.signedIn)
    for (let i = 0; i < 100 && !signedOut(); i++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    clearInterval(repeat)
    const ended = signedOut()
    ws.close()
    await stop()
    expect(ended).toBe(true)
  })

  test('a new token with the same account is the one checked next', async () => {
    const account = { sub: '1' }
    let revoked = null
    const whoIs = jest.fn(async (url, token) =>
      token === revoked ? null : account
    )
    const { open, stop } = await start({ whoIs, recheckMs: 60 })
    const ws = await open()
    const auth = (token) =>
      ws.send(JSON.stringify({ type: 'auth', payload: { token } }))
    auth('old')
    await ws.next('identity')
    auth('new')
    await new Promise((resolve) => setTimeout(resolve, 20))
    revoked = 'old'
    whoIs.mockClear()
    await new Promise((resolve) => setTimeout(resolve, 150))
    const asked = new Set(whoIs.mock.calls.map(([, token]) => token))
    const last = ws.got.filter(({ type }) => type === 'identity').pop()
    ws.close()
    await stop()
    expect([...asked]).toEqual(['new'])
    expect(last.payload.signedIn).toBe(true)
  })

  /** What the server answers an ordinary request with. */
  const status = ({ port }) =>
    new Promise((resolve, reject) =>
      http
        .get({ port, host: '127.0.0.1', agent: false }, (res) => {
          res.resume()
          resolve(res.statusCode)
        })
        .on('error', reject)
    )

  // With no listener for it, a socket's error is thrown and the process ends.
  test.each([
    ['on another path', '/elsewhere', {}],
    ['from an origin the site does not list', '/_sockets', { origins: [] }],
    ['past the limit per address', '/_sockets', { maxPerAddress: 0 }],
  ])('a connection reset on an upgrade %s', async (name, path, options) => {
    const started = await start(options)
    const { client, socket } = await upgrade(started, path)
    expect(socket.listenerCount('error')).toBeGreaterThan(0)
    // Not events.once(): it rejects on the error this sends.
    const closed = new Promise((resolve) => socket.on('close', resolve))
    socket.destroy(
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    )
    await closed
    client.destroy()
    expect(await status(started)).toBe(200)
    await started.stop()
  })

  test('a failed handshake gives its place in the limit back', async () => {
    const started = await start({ maxPerAddress: 1 })
    // No Sec-WebSocket-Key, so ws refuses it and no WebSocket ever closes.
    const { client, socket } = await upgrade(started, '/_sockets')
    await new Promise((resolve) => {
      if (socket.destroyed) return resolve()
      socket.once('close', resolve)
      client.resume()
    })
    const ws = await started.open()
    await ws.next('hello')
    // The place is taken again, and given back once.
    await expect(started.open()).rejects.toThrow('429')
    const closed = new Promise((resolve) => ws.once('close', resolve))
    ws.close()
    await closed
    const next = await started.open()
    next.close()
    await started.stop()
  })

  test('an upgrade with a path that is no URL is left alone', async () => {
    const started = await start()
    const { client, socket } = await upgrade(started, '//')
    expect(socket.destroyed).toBe(false)
    client.destroy()
    socket.destroy()
    expect(await status(started)).toBe(200)
    await started.stop()
  })

  test('a sign-in is checked with Drupal before it counts', async () => {
    const who = jest.fn((url, token) =>
      Promise.resolve(
        token === 'good'
          ? { sub: '1', preferred_username: 'ed', roles: ['content_editor'] }
          : token === 'named'
            ? { sub: '2', name: 'Named' }
            : null
      )
    )
    const { open, stop } = await start({
      drupalUrl: 'http://d.test',
      whoIs: who,
    })
    const ws = await open()
    await ws.next('hello')
    const identity = () => {
      ws.got.splice(0)
      return ws.next('identity')
    }

    let next = identity()
    ws.send(JSON.stringify({ type: 'auth', payload: { token: 'good' } }))
    expect((await next).payload).toMatchObject({
      name: 'ed',
      signedIn: true,
      roles: ['content_editor'],
    })
    expect(who).toHaveBeenCalledWith('http://d.test', 'good')

    next = identity()
    ws.send(JSON.stringify({ type: 'auth', payload: { token: 'named' } }))
    expect((await next).payload).toMatchObject({ name: 'Named' })

    next = identity()
    ws.send('{ "payload": {}, "type": "auth" }')
    expect((await next).payload.signedIn).toBe(false)
    expect(who).toHaveBeenLastCalledWith('http://d.test', null)
    ws.close()
    await stop()
  })

  test('who hears of a change is asked with the token of the reader', async () => {
    const asked = []
    const drupal = http.createServer((req, res) => {
      if (req.url === '/api') return res.end()
      asked.push([req.url, req.headers.authorization])
      res.statusCode = req.headers.authorization ? 200 : 403
      res.end(
        JSON.stringify({
          data: {
            type: 'node--topic',
            attributes: { drupal_internal__nid: 23 },
          },
        })
      )
    })
    await new Promise((resolve) => drupal.listen(0, '127.0.0.1', resolve))
    const token = 't'.repeat(20)
    const { sockets, open, stop } = await start({
      drupalUrl: `http://127.0.0.1:${drupal.address().port}`,
      endpoint: '/api',
      whoIs: (url, t) => Promise.resolve(t === token ? { sub: '1' } : null),
    })
    const id = '00000000-0000-4000-8000-000000000023'
    const say = (ws, type, payload) =>
      ws.send(JSON.stringify({ type, payload }))
    const member = await open()
    const visitor = await open()
    say(member, 'auth', { token })
    await member.next('identity')
    for (const ws of [member, visitor])
      say(ws, 'shows', { resources: [['node--topic', id]] })
    while (asked.length < 2 || ![...sockets.hub.clients.values()][0].reads.size)
      await new Promise((resolve) => setTimeout(resolve, 5))
    expect(asked.map(([url]) => url)).toEqual([
      `/api/node/topic/${id}`,
      `/api/node/topic/${id}`,
    ])
    expect(asked.map(([, as]) => as)).toContain(`Bearer ${token}`)
    sockets.contentChanged(['node:23'])
    expect((await member.next('content:changed')).payload.tags).toEqual([
      'node:23',
    ])
    say(visitor, 'ping', {})
    await visitor.next('pong')
    expect(JSON.stringify(visitor.got)).not.toContain('node:23')
    member.close()
    visitor.close()
    await new Promise((resolve) => drupal.close(resolve))
    await stop()
  })

  test('a token is not used for someone a handler has named since', async () => {
    const readTag = jest.fn(() => null)
    const { sockets, open, stop } = await start({
      whoIs: () => Promise.resolve({ sub: '1' }),
      readTag,
    })
    const ws = await open()
    ws.send(JSON.stringify({ type: 'auth', payload: { token: 'susan' } }))
    await ws.next('identity')
    const [client] = sockets.hub.clients.values()
    const resources = [['node--topic', '00000000-0000-4000-8000-000000000023']]
    const asked = async () => {
      ws.got.splice(0)
      ws.send(JSON.stringify({ type: 'shows', payload: { resources } }))
      ws.send(JSON.stringify({ type: 'ping' }))
      await ws.next('pong')
      return readTag.mock.calls.pop()[1]
    }
    expect(await asked()).toEqual({
      token: 'susan',
      user: { sub: '1' },
      client,
    })
    for (const user of [null, { sub: '2' }]) {
      sockets.hub.identify(client, user)
      expect(await asked()).toEqual({ token: undefined, user, client })
    }
    ws.close()
    await stop()
  })

  test("a site's naming, roles claim and describe reach the hub", async () => {
    const who = () => Promise.resolve({ sub: '1', mail: 'a@b.test', g: ['x'] })
    const { open, stop } = await start({
      drupalUrl: 'http://d.test',
      whoIs: who,
      name: (user) => (user ? user.mail : 'Guest'),
      rolesClaim: 'g',
      describe: (person) => ({ ...person, seen: true }),
    })
    const ws = await open()
    expect((await ws.next('hello')).payload.name).toBe('Guest')
    ws.send(
      JSON.stringify({ type: 'auth', payload: { token: 't'.repeat(20) } })
    )
    expect((await ws.next('identity')).payload).toMatchObject({
      name: 'a@b.test',
      roles: ['x'],
    })
    ws.send(JSON.stringify({ type: 'join', channel: 'page:/en' }))
    expect((await ws.next('presence')).payload.people[0].seen).toBe(true)
    ws.close()
    await stop()
  })

  test('frames are not compressed unless the site asks', async () => {
    const plain = await start()
    const a = await plain.open(undefined, { perMessageDeflate: true })
    expect(a.extensions).toBe('')
    a.close()
    await plain.stop()

    const deflating = await start({ perMessageDeflate: true })
    const b = await deflating.open(undefined, { perMessageDeflate: true })
    expect(b.extensions).toContain('permessage-deflate')
    b.close()
    await deflating.stop()
  })

  test('only allowed origins may connect, when the site lists them', async () => {
    const listed = await start({ origins: ['https://cms.test'] })
    await expect(
      listed.open(undefined, { origin: 'https://evil.test' })
    ).rejects.toThrow(/403/)
    await expect(listed.open()).rejects.toThrow(/403/)
    const ok = await listed.open(undefined, { origin: 'https://cms.test' })
    await ok.next('hello')
    ok.close()
    await listed.stop()

    const checked = await start({
      origins: (origin, req) => origin.endsWith('.cms.test') && !!req.url,
    })
    await expect(
      checked.open(undefined, { origin: 'https://cms.test.evil' })
    ).rejects.toThrow(/403/)
    const sub = await checked.open(undefined, { origin: 'https://a.cms.test' })
    sub.close()
    await checked.stop()

    const any = await start()
    const anywhere = await any.open(undefined, { origin: 'https://evil.test' })
    anywhere.close()
    await any.stop()
  })

  test('a join sent while the sign-in is still checked settles signed in', async () => {
    let answer
    const who = () => new Promise((resolve) => (answer = resolve))
    const { open, stop } = await start({
      drupalUrl: 'http://d.test',
      whoIs: who,
    })
    const ws = await open()
    await ws.next('hello')
    ws.send(
      JSON.stringify({ type: 'auth', payload: { token: 't'.repeat(20) } })
    )
    ws.send(
      JSON.stringify({
        type: 'join',
        channel: 'page:/en',
        payload: { activity: 'editing' },
      })
    )
    const early = await ws.next('presence')
    expect(early.payload.people[0]).toMatchObject({
      signedIn: false,
      activity: 'editing',
    })
    ws.got.splice(0)
    answer({ sub: '1', preferred_username: 'ed', roles: ['content_editor'] })
    const settled = await ws.next('presence')
    expect(settled.payload.people[0]).toMatchObject({
      name: 'ed',
      signedIn: true,
      roles: ['content_editor'],
      activity: 'editing',
    })
    ws.close()
    await stop()
  })

  test('a socket that answers pings stays open', async () => {
    const { open, stop } = await start({ heartbeatMs: 100 })
    const ws = await open()
    await ws.next('hello')
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
    await stop()
  })

  test('a socket that stops answering pings is closed', async () => {
    const { open, stop } = await start({ heartbeatMs: 30 })
    const ws = await open()
    await ws.next('hello')
    // ws answers pings in its receiver; take that away.
    ws._receiver.removeAllListeners('ping')
    ws._receiver.on('ping', () => {})
    const closed = new Promise((resolve) => ws.on('close', resolve))
    await closed
    await stop()
  })

  test('what a dead socket was sent is told again on the next', async () => {
    const { sockets, open, stop } = await start({ heartbeatMs: 100 })
    const resumed = async (ws, resume) => {
      ws.send(JSON.stringify({ type: 'resume', payload: { resume } }))
      await new Promise((resolve) => setTimeout(resolve, 60))
      ws.close()
      return ws.got.filter(({ type }) => type === 'content:changed').length
    }
    const dead = await open()
    const { resume } = (await dead.next('hello')).payload
    // The network is gone: it reads nothing, so it answers no ping.
    dead._socket.pause()
    await new Promise((resolve) => setTimeout(resolve, 20))
    sockets.contentChanged(['node_list'])
    await new Promise((resolve) => setTimeout(resolve, 280))
    expect(await resumed(await open(), resume)).toBe(1)

    // One that closes as it should had all it was sent.
    const page = await open()
    const again = (await page.next('hello')).payload.resume
    await new Promise((resolve) => setTimeout(resolve, 20))
    sockets.contentChanged(['node_list'])
    await page.next('content:changed')
    await new Promise((resolve) => setTimeout(resolve, 20))
    page.close()
    await new Promise((resolve) => page.on('close', resolve))
    expect(await resumed(await open(), again)).toBe(0)
    dead.terminate()
    await stop()
  })

  test('an oversized message closes its socket', async () => {
    const { open, stop } = await start()
    const ws = await open()
    await ws.next('hello')
    const closed = new Promise((resolve) => ws.on('close', resolve))
    ws.send('x'.repeat(9 * 1024))
    await closed
    await stop()
  })

  test('one address may hold only so many sockets', async () => {
    const { open, stop } = await start({ maxPerAddress: 1 })
    const first = await open()
    await first.next('hello')
    await expect(open()).rejects.toThrow(/429/)
    const closed = new Promise((resolve) => first.on('close', resolve))
    first.close()
    await closed
    // Its place comes free once it has gone.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const again = await open()
    await again.next('hello')
    again.close()
    await stop()
  })

  test('a socket that floods is cut off', async () => {
    const { open, stop } = await start({ messagesPerSecond: 1 })
    const ws = await open()
    await ws.next('hello')
    const closed = new Promise((resolve) =>
      ws.on('close', (code) => resolve(code))
    )
    for (let i = 0; i < 60; i++) ws.send(JSON.stringify({ type: 'ping' }))
    expect(await closed).toBe(1008)
    // A burst of two got answers; the rest were dropped.
    expect(ws.got.filter((m) => m.type === 'pong')).toHaveLength(2)
    await stop()
  })

  test('a sign-in is checked once per token, and only so often', async () => {
    const who = jest.fn(() => Promise.resolve({ sub: '1', name: 'Ed' }))
    const { open, stop } = await start({
      drupalUrl: 'http://d.test',
      whoIs: who,
      checksPerMinute: 2,
    })
    const ws = await open()
    await ws.next('hello')
    const auth = (token) =>
      ws.send(JSON.stringify({ type: 'auth', payload: { token } }))
    const identities = (n) =>
      new Promise((resolve) => {
        const check = () =>
          ws.got.filter((m) => m.type === 'identity').length >= n
            ? resolve()
            : setTimeout(check, 10)
        check()
      })
    auth('aaaa')
    await identities(1)
    auth('aaaa')
    await identities(2)
    expect(who).toHaveBeenCalledTimes(1)
    // A new token is checked; past the minute's allowance, one is not.
    auth('bbbb')
    await identities(3)
    auth('cccc')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(who).toHaveBeenCalledTimes(2)
    ws.close()
    await stop()
  })

  describe('resume', () => {
    const accounts = {
      susan: { sub: '7', name: 'Susan' },
      renewed: { sub: '7', name: 'Susan' },
      ben: { sub: '8', name: 'Ben' },
    }
    const say = (ws, type, payload, channel) =>
      ws.send(JSON.stringify({ type, channel, payload }))
    /** Waits until `ws` has heard `n` messages of a type; gives the last. */
    const heard = async (ws, type, n = 1) => {
      for (let tries = 0; tries < 400; tries++) {
        const all = ws.got.filter((m) => m.type === type)
        if (all.length >= n) return all[n - 1].payload
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      throw new Error(`no ${type} (${n}): ${JSON.stringify(ws.got)}`)
    }
    /** A server with a private room, and a socket whose reader is in it. */
    const inRoom = async (token, options) => {
      const who = jest.fn(async (url, t) => accounts[t] || null)
      const live = await start({
        whoIs: who,
        handlers: {
          room: {
            presence: true,
            authorize: (h, c, client) => !token || client.signedIn,
          },
        },
        ...options,
      })
      const ws = await live.open()
      const { id, resume } = await heard(ws, 'hello')
      if (token) {
        say(ws, 'auth', { token })
        await heard(ws, 'identity')
      }
      say(ws, 'join', {}, 'room:A')
      await heard(ws, 'presence')
      const stop = () => {
        live.sockets.close()
        return live.stop()
      }
      return { ...live, stop, who, ws, id, resume }
    }
    const back = async (open, payload) => {
      const ws = await open()
      say(ws, 'resume', payload)
      say(ws, 'join', {}, 'room:A')
      return { ws, hello: await heard(ws, 'hello', 2) }
    }

    test('after a network drop the same reader goes on, with a newer token too', async () => {
      const { open, stop, ws, id, resume } = await inRoom('susan')
      ws.terminate()
      const first = await back(open, { resume, token: 'renewed' })
      expect(first.hello).toMatchObject({ id, channels: ['room:A'] })
      expect(await heard(first.ws, 'identity')).toMatchObject({ name: 'Susan' })
      first.ws.terminate()
      const { hello } = await back(open, {
        resume: first.hello.resume,
        token: 'susan',
      })
      expect(hello.id).toBe(id)
      await stop()
    })

    test('nobody, another reader or a failed check does not', async () => {
      const log = jest.fn()
      const { open, stop, ws, id, resume, who } = await inRoom('susan', { log })
      ws.terminate()
      who.mockImplementation(async (url, t) => {
        if (t === 'susan') throw new Error('Drupal is down')
        return accounts[t] || null
      })
      for (const token of ['', 'ben', 'made-up', 'susan']) {
        const { ws: again, hello } = await back(open, { resume, token })
        expect(hello.id).not.toBe(id)
        expect(JSON.stringify(again.got.slice(0, 2))).not.toMatch(
          /room:A|Susan/
        )
        // Ben may be in the room as himself; the others may not.
        if (token === 'ben') await heard(again, 'presence')
        else await heard(again, 'error')
        again.terminate()
      }
      expect(log).toHaveBeenCalledWith('sign-in not checked: Drupal is down')
      await stop()
    })

    test('a site with no sign-in resumes by the token, and asks nobody', async () => {
      const { open, stop, ws, id, resume, who } = await inRoom('')
      ws.terminate()
      const { hello } = await back(open, { resume, token: '' })
      expect(hello).toMatchObject({ id, channels: ['room:A'] })
      expect(who).not.toHaveBeenCalled()
      await stop()
    })

    test('a token in the URL is not read, and a socket has one try', async () => {
      const { open, stop, resume, id, ws } = await inRoom('')
      const other = await open(`/_sockets?resume=${resume}`)
      expect((await heard(other, 'hello')).id).not.toBe(id)
      say(other, 'resume', { resume: 'a guess' })
      await heard(other, 'hello', 2)
      say(other, 'resume', { resume, token: '' })
      await heard(other, 'error')
      expect(other.got.filter((m) => m.type === 'hello')).toHaveLength(2)
      ws.send('{"type":"ping"}')
      await heard(ws, 'pong')
      const late = await open()
      late.send('{ "payload": { "resume": "a guess" }, "type": "resume" }')
      expect((await heard(late, 'hello', 2)).channels).toEqual([])
      const garbled = await open()
      garbled.send('{"type":"resume" broken')
      await heard(garbled, 'error')
      await stop()
    })

    test('a socket whose identity went on elsewhere is closed', async () => {
      const { open, stop, ws, id, resume } = await inRoom('')
      const { hello } = await back(open, { resume, token: '' })
      expect(hello.id).toBe(id)
      const closed = new Promise((resolve) => ws.on('close', resolve))
      say(ws, 'join', {}, 'room:B')
      await closed
      await stop()
    })
  })

  describe('a sign-in that ends', () => {
    const identities = (ws) => ws.got.filter((m) => m.type === 'identity')
    const until = async (test) => {
      for (let tries = 0; !test(); tries++) {
        if (tries > 400) throw new Error(`never: ${test}`)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    const signIn = (ws, token) =>
      ws.send(JSON.stringify({ type: 'auth', payload: { token } }))

    test('is checked again, and ends the rooms when Drupal says no', async () => {
      let account = { sub: '7', name: 'Susan', roles: ['a'] }
      const who = jest.fn(async () => account)
      const { sockets, open, stop } = await start({
        whoIs: who,
        recheckMs: 20,
        handlers: { room: { authorize: (h, c, client) => client.signedIn } },
      })
      const ws = await open()
      signIn(ws, 'susan')
      await until(() => identities(ws).length === 1)
      ws.send(JSON.stringify({ type: 'join', channel: 'room:A' }))
      await until(() => sockets.hub.members('room:A').length)
      // Nothing new: nothing said.
      await until(() => who.mock.calls.length > 3)
      expect(identities(ws)).toHaveLength(1)
      account = null
      await until(() => identities(ws).length === 2)
      expect(identities(ws)[1].payload.signedIn).toBe(false)
      expect(sockets.hub.members('room:A')).toHaveLength(0)
      // Nobody is not checked.
      const { length } = who.mock.calls
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(who).toHaveBeenCalledTimes(length)
      ws.close()
      await stop()
    })

    test('a sign-out counts while the token is being checked again', async () => {
      const answers = []
      const who = jest.fn(() => new Promise((resolve) => answers.push(resolve)))
      const { open, stop } = await start({ whoIs: who, recheckMs: 10 })
      const ws = await open()
      signIn(ws, 'susan')
      await until(() => answers.length === 1)
      answers[0]({ sub: '7', name: 'Susan' })
      await until(() => answers.length === 2)
      signIn(ws, '')
      await until(() => identities(ws).length === 2)
      answers[1]({ sub: '7', name: 'Susan', roles: ['new'] })
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(identities(ws).map((m) => m.payload.signedIn)).toEqual([
        true,
        false,
      ])
      ws.close()
      await stop()
    })

    test('ends at once, past the limit and before a slow check', async () => {
      const answers = []
      const who = jest.fn(() => new Promise((resolve) => answers.push(resolve)))
      const { open, stop } = await start({
        whoIs: who,
        checksPerMinute: 1,
        recheckMs: 0,
      })
      const ws = await open()
      signIn(ws, 'susan')
      await until(() => answers.length)
      signIn(ws, '')
      await until(() => identities(ws).length === 1)
      answers[0]({ sub: '7', name: 'Susan' })
      await new Promise((resolve) => setTimeout(resolve, 30))
      // The sign-in that was still being checked does not undo it.
      expect(identities(ws).map((m) => m.payload.signedIn)).toEqual([false])
      // A sign-in nobody may check is no sign-in.
      signIn(ws, 'other')
      await until(() => identities(ws).length === 2)
      expect(identities(ws)[1].payload.signedIn).toBe(false)
      expect(who).toHaveBeenCalledTimes(1)
      ws.close()
      await stop()
    })
  })

  test('close lets go of every socket', async () => {
    const { sockets, open, stop } = await start()
    const ws = await open()
    await ws.next('hello')
    const closed = new Promise((resolve) => ws.on('close', resolve))
    sockets.close()
    await closed
    await stop()
  })
})

describe('purgeHandler', () => {
  const request = (method, headers = {}, body = '') => {
    const req = new EventEmitter()
    Object.assign(req, { method, headers, destroy: jest.fn() })
    const res = { statusCode: 0, end: jest.fn() }
    return {
      req,
      res,
      send() {
        if (body) req.emit('data', body)
        req.emit('end')
      },
    }
  }
  const sockets = () => ({ contentChanged: jest.fn() })

  test('takes a POST with the secret and passes its tags on', () => {
    const target = sockets()
    const handle = purgeHandler(target, { secret: 's', ignore: /^session/ })
    const r = request(
      'POST',
      { 'x-druxt-sockets-secret': 's' },
      'node:1,node_list, session:9\nconfig:x'
    )
    handle(r.req, r.res)
    r.send()
    expect(target.contentChanged).toHaveBeenCalledWith([
      'node:1',
      'node_list',
      'config:x',
    ])
    expect(r.res.statusCode).toBe(204)
  })

  test('refuses other methods, a wrong secret, and no secret at all', () => {
    const target = sockets()
    let r = request('GET')
    purgeHandler(target, { secret: 's' })(r.req, r.res)
    expect(r.res.statusCode).toBe(405)

    r = request('POST', { 'x-druxt-sockets-secret': 'nope' })
    purgeHandler(target, { secret: 's' })(r.req, r.res)
    expect(r.res.statusCode).toBe(403)

    r = request('POST', { 'x-druxt-sockets-secret': '' })
    purgeHandler(target)(r.req, r.res)
    expect(r.res.statusCode).toBe(403)
    expect(target.contentChanged).not.toHaveBeenCalled()
  })

  test('an empty purge tells nobody; no sockets yet is a 503', () => {
    const target = sockets()
    let r = request('POST', { 'x-druxt-sockets-secret': 's' })
    purgeHandler(() => target, { secret: 's' })(r.req, r.res)
    r.send()
    expect(r.res.statusCode).toBe(204)
    expect(target.contentChanged).not.toHaveBeenCalled()

    r = request('POST', { 'x-druxt-sockets-secret': 's' }, 'node:1')
    purgeHandler(() => null, { secret: 's' })(r.req, r.res)
    r.send()
    expect(r.res.statusCode).toBe(503)
  })

  test('a purge too long to read is everything', () => {
    const target = sockets()
    const r = request('POST', { 'x-druxt-sockets-secret': 's' })
    purgeHandler(target, { secret: 's' })(r.req, r.res)
    for (let i = 0; i < 9; i++) r.req.emit('data', 'node:1,'.repeat(5000))
    r.send()
    expect(target.contentChanged.mock.calls).toEqual([[[]]])
    expect(r.res.statusCode).toBe(204)
  })

  test('readTags keeps only tag-shaped words', () => {
    expect(readTags(' a:1,\n b , <script> ')).toEqual(['a:1', 'b'])
    expect(readTags()).toEqual([])
  })
})

describe('whoIs', () => {
  /** A stand-in for http.request answering with `status` and `body`. */
  const fake = (status, body, { fail, hang, cut } = {}) =>
    jest.fn((url, options, callback) => {
      const req = new EventEmitter()
      req.destroy = jest.fn(() => req.emit('error', new Error('timeout')))
      req.end = () => {
        if (fail) return req.emit('error', new Error('down'))
        if (hang) return req.emit('timeout')
        const res = new EventEmitter()
        res.statusCode = status
        callback(res)
        res.emit('data', body)
        if (!cut) res.emit('end')
        req.emit('close')
      }
      return req
    })
  const token = 'a'.repeat(32)

  test('a good token is the account Drupal names', async () => {
    const request = fake(200, JSON.stringify({ sub: '1', name: 'Ed' }))
    await expect(whoIs('https://d.test', token, { request })).resolves.toEqual({
      sub: '1',
      name: 'Ed',
    })
    const [url, options] = request.mock.calls[0]
    expect(String(url)).toBe('https://d.test/oauth/userinfo')
    expect(options.headers.Authorization).toBe(`Bearer ${token}`)
    await whoIs('https://d.test/cms/', token, { request })
    expect(String(request.mock.calls[1][0])).toBe(
      'https://d.test/cms/oauth/userinfo'
    )
  })

  test('anything else is nobody', async () => {
    await expect(whoIs(undefined, token)).resolves.toBe(null)
    await expect(whoIs('http://d.test', 42)).resolves.toBe(null)
    await expect(whoIs('http://d.test', 'short')).resolves.toBe(null)
    const cases = [
      fake(401, '{}'),
      fake(200, '{}'),
      fake(200, 'not json'),
      fake(0, '', { fail: true }),
      fake(0, '', { hang: true }),
      fake(200, '{"sub":', { cut: true }),
    ]
    for (const request of cases) {
      await expect(whoIs('http://d.test', token, { request })).resolves.toBe(
        null
      )
    }
  })

  test('picks the transport by scheme', async () => {
    const httpsMod = require('https')
    const spies = [
      jest.spyOn(http, 'request').mockImplementation(fake(401, '{}')),
      jest.spyOn(httpsMod, 'request').mockImplementation(fake(401, '{}')),
    ]
    await whoIs('http://d.test', token)
    await whoIs('https://d.test', token)
    expect(spies[0]).toHaveBeenCalled()
    expect(spies[1]).toHaveBeenCalled()
    spies.forEach((s) => s.mockRestore())
  })
})

describe('what the example sites met', () => {
  const upgrade = (port, path) => {
    const socket = net.connect(port, '127.0.0.1')
    const closed = new Promise((resolve) => socket.on('close', resolve))
    socket.on('error', () => {})
    socket.resume()
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\n` +
        'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
        `Sec-WebSocket-Key: ${Buffer.from('sixteen letters.').toString('base64')}\r\n\r\n`
    )
    return { socket, closed }
  }

  test('two on one server close what is for neither, and share the rest', async () => {
    const { server, open, stop, port } = await start({ path: '/_a' })
    attachSockets(server, { path: '/_b' })
    for (const path of ['/_a', '/_b']) {
      const ws = await open(path)
      await ws.next('hello')
      ws.close()
    }
    const { closed } = await upgrade(port, '/_c')
    await closed
    await stop()
  })

  test('an upgrade on another path is closed, unless someone else has it', async () => {
    const { server, stop, port } = await start()
    await upgrade(port, '/other').closed
    const other = jest.fn((req, socket) => socket.end('mine'))
    server.on('upgrade', other)
    await upgrade(port, '/other').closed
    expect(other).toHaveBeenCalledTimes(1)
    await stop()
  })

  test('what follows a join waits while the join is checked', async () => {
    const heard = []
    const { sockets, open, stop } = await start({
      handlers: {
        room: {
          authorize: (hub, channel) =>
            new Promise((resolve) =>
              setTimeout(resolve, 20, channel !== 'room:no')
            ),
          message: (hub, channel, client, type) => heard.push([channel, type]),
        },
      },
    })
    const ws = await open()
    const say = (type, channel) => ws.send(JSON.stringify({ type, channel }))
    say('join', 'room:a')
    say('one', 'room:a')
    say('two', 'room:a')
    say('join', 'room:gone')
    say('leave', 'room:gone')
    say('join', 'room:no')
    say('one', 'room:no')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(heard).toEqual([
      ['room:a', 'one'],
      ['room:a', 'two'],
    ])
    expect(sockets.hub.members('room:a')).toHaveLength(1)
    // It left before it was let in, so it is no member.
    expect(sockets.hub.members('room:gone')).toHaveLength(0)
    expect(
      ws.got.filter(({ type }) => type === 'error').map((m) => m.payload)
    ).toEqual([
      { message: 'Not allowed.' },
      { message: 'Join the channel first.' },
    ])
    ws.close()
    await stop()
  })

  test('a handler reads the request a socket came with', async () => {
    const authorize = jest.fn((hub, channel, { request }) =>
      /SESSx=1/.test(request.headers.cookie)
    )
    const { sockets, open, stop } = await start({
      handlers: { room: { authorize } },
    })
    const ws = await open(undefined, { headers: { cookie: 'SESSx=1' } })
    ws.send(JSON.stringify({ type: 'join', channel: 'room:a' }))
    ws.send(JSON.stringify({ type: 'ping' }))
    await ws.next('pong')
    expect(sockets.hub.members('room:a')).toHaveLength(1)
    expect(authorize.mock.calls[0][2].request.address).toBe('127.0.0.1')
    ws.close()
    await stop()
  })

  test('a sign-out counts in the middle of a flood', async () => {
    const { sockets, open, stop } = await start({
      whoIs: () => Promise.resolve({ sub: '1' }),
      messagesPerSecond: 2,
    })
    const ws = await open()
    const auth = (token) =>
      ws.send(JSON.stringify({ type: 'auth', payload: { token } }))
    auth('t'.repeat(20))
    await ws.next('identity')
    for (let i = 0; i < 20; i++) ws.send(JSON.stringify({ type: 'ping' }))
    auth('')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const [client] = sockets.hub.clients.values()
    expect(client.signedIn).toBe(false)
    ws.close()
    await stop()
  })
})
