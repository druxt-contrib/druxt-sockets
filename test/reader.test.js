/**
 * @jest-environment node
 */
const http = require('http')
const https = require('https')
const { createReader, tagOf } = require('../src/server/reader')

const id = '00000000-0000-4000-8000-000000000023'
const topic = { type: 'node--topic', id }
const doc = (attributes, type = 'node--topic') =>
  JSON.stringify({ data: { type, attributes } })

/** Drupal with one topic, for those `allowed` answers 200 to. */
const drupal = async (allowed, index = '') => {
  const asked = []
  const server = http.createServer((req, res) => {
    const { authorization = '' } = req.headers
    if (/^\/(jsonapi|api)$/.test(req.url)) return res.end(index)
    asked.push([req.url, authorization])
    res.statusCode = allowed(authorization)
    if (res.statusCode === 0) return req.socket.destroy()
    res.end(doc({ drupal_internal__nid: 23, drupal_internal__vid: 99 }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    asked,
    drupalUrl: `http://127.0.0.1:${server.address().port}/`,
    stop: () => new Promise((resolve) => server.close(resolve)),
  }
}

test('asks Drupal as the reader, and gives the tag of what they may read', async () => {
  const { asked, drupalUrl, stop } = await drupal((as) =>
    as === 'Bearer member' ? 200 : 403
  )
  const readTag = createReader({ drupalUrl, endpoint: 'api/' })
  await expect(readTag(topic, { token: 'member' })).resolves.toBe('node:23')
  await expect(readTag(topic, { token: 'other' })).resolves.toBe(null)
  await expect(readTag(topic)).resolves.toBe(null)
  expect(asked).toEqual([
    [`/api/node/topic/${id}`, 'Bearer member'],
    [`/api/node/topic/${id}`, 'Bearer other'],
    [`/api/node/topic/${id}`, ''],
  ])
  await stop()
})

test('a token that has run out reads as a visitor; no answer is no', async () => {
  let status = 200
  const { drupalUrl, stop } = await drupal((as) => (as ? 401 : status))
  const readTag = createReader({ drupalUrl })
  await expect(readTag(topic, { token: 'old' })).resolves.toBe('node:23')
  readTag.purged(['node:23'])
  status = 0
  await expect(readTag(topic, { token: 'old' })).resolves.toBe(null)
  await stop()
  await expect(createReader()(topic)).resolves.toBe(null)
})

test('visitors share an answer until a purge or a minute later', async () => {
  let time = 0
  let status = 200
  const { asked, drupalUrl, stop } = await drupal(() => status)
  const readTag = createReader({ drupalUrl, now: () => time })
  await Promise.all([readTag(topic), readTag(topic)])
  expect(asked).toHaveLength(1)
  readTag.purged(['node:2'])
  await readTag(topic)
  expect(asked).toHaveLength(1)
  time = 60000
  await readTag(topic)
  expect(asked).toHaveLength(2)
  // Unpublished: the purge ends the answer at once.
  status = 403
  readTag.purged(['node:23'])
  await expect(readTag(topic)).resolves.toBe(null)
  // Published again: a refusal ends with any purge, as it has no tag.
  status = 200
  readTag.purged(['node:23'])
  await expect(readTag(topic)).resolves.toBe('node:23')
  // An answer still on its way may be from before the purge.
  time = 200000
  const early = readTag(topic)
  await new Promise(setImmediate)
  readTag.purged(['node:7'])
  await early
  await readTag(topic)
  expect(asked).toHaveLength(6)
  await stop()
})

test('asks eight at a time, and gives up on one that hangs', async () => {
  const requests = []
  const request = jest.fn((url, options, callback) => {
    const req = new (require('events'))()
    req.end = () => {}
    req.destroy = () => req.emit('close')
    requests.push({ req, callback })
    return req
  })
  const readTag = createReader({ drupalUrl: 'http://d.test', request })
  const all = Array.from({ length: 9 }, (_, i) =>
    readTag({ type: 'node--topic', id: String(i) }, { token: 't' })
  )
  // First, the index: with none to read, the usual addresses.
  expect(requests).toHaveLength(1)
  requests.pop().req.emit('close')
  await new Promise(setImmediate)
  expect(requests).toHaveLength(8)
  requests[0].req.emit('timeout')
  await expect(all[0]).resolves.toBe(null)
  expect(requests).toHaveLength(9)
  const res = new (require('events'))()
  requests[1].callback(res)
  res.emit('error', new Error('cut'))
  await expect(all[1]).resolves.toBe(null)
})

test('what waits too long, or behind too many, is refused and not kept', async () => {
  let time = 0
  const requests = []
  const request = (url, options, callback) => {
    const req = new (require('events'))()
    req.end = () => {}
    req.answer = (status, body) => {
      const res = new (require('events'))()
      res.statusCode = status
      callback(res)
      res.emit('data', body)
      res.emit('end')
    }
    requests.push(req)
    return req
  }
  const readTag = createReader({
    drupalUrl: 'http://d.test',
    request,
    now: () => time,
    waiting: 2,
  })
  const ask = (n) => readTag({ type: 'node--topic', id: String(n) })
  const settled = () => new Promise(setImmediate)
  const first = Array.from({ length: 8 }, (_, i) => ask(i))
  requests.shift().answer(404, '')
  await settled()
  expect(requests).toHaveLength(8)
  const held = [ask(8), ask(9)]
  await settled()
  // Two wait already, so a third is told no at once.
  await expect(ask(10)).resolves.toBe(null)
  expect(requests).toHaveLength(8)

  time = 30001
  const node = doc({ drupal_internal__nid: 23 })
  requests[0].answer(200, node)
  await expect(first[0]).resolves.toBe('node:23')
  // Both have waited too long, and Drupal is not asked for them.
  await expect(Promise.all(held)).resolves.toEqual([null, null])
  expect(requests).toHaveLength(8)
  // No answer is kept for a visitor from a question nobody asked.
  const again = ask(10)
  await settled()
  requests[8].answer(200, node)
  await expect(again).resolves.toBe('node:23')
})

test('with nothing let to wait, what need not wait is asked', async () => {
  const request = (url, options, callback) => {
    const req = new (require('events'))()
    req.end = () => {
      const res = new (require('events'))()
      res.statusCode = 200
      callback(res)
      res.emit('data', doc({ drupal_internal__nid: 23 }))
      res.emit('end')
    }
    return req
  }
  const readTag = createReader({
    drupalUrl: 'http://d.test',
    request,
    waiting: 0,
  })
  await expect(readTag({ type: 'node--topic', id: '1' })).resolves.toBe(
    'node:23'
  )
})

test('what waits too long is refused though Drupal answers nothing', async () => {
  jest.useFakeTimers()
  let time = 0
  const request = jest.fn(() => {
    const req = new (require('events'))()
    req.end = () => {}
    return req
  })
  const readTag = createReader({
    drupalUrl: 'http://d.test',
    // Drupal answers for JSON:API's index, and then nothing more.
    request: (url, options, callback) => {
      const req = request()
      if (url.pathname !== '/jsonapi') return req
      const res = new (require('events'))()
      res.statusCode = 404
      callback(res)
      res.emit('end')
      return req
    },
    now: () => time,
  })
  const settled = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  const told = []
  const ask = (n) =>
    readTag({ type: 'node--topic', id: String(n) }).then((tag) =>
      told.push([n, tag])
    )
  for (let n = 0; n < 9; n++) ask(n)
  await settled()
  const pass = async (ms) => {
    time += ms
    jest.advanceTimersByTime(ms)
    await settled()
  }
  await pass(20000)
  ask(9)
  await settled()
  await pass(9999)
  expect(told).toEqual([])
  await pass(1)
  expect(told).toEqual([[8, null]])
  // The one that came later has its own 30 seconds.
  await pass(20000)
  expect(told).toEqual([
    [8, null],
    [9, null],
  ])
  jest.useRealTimers()
})

test('picks the transport by scheme', () => {
  const req = { on: () => {}, end: () => {} }
  const spy = jest.spyOn(https, 'request').mockReturnValue(req)
  createReader({ drupalUrl: 'https://d.test' })(topic)
  expect(spy).toHaveBeenCalled()
  spy.mockRestore()
})

test('the tag has the entity id, never the revision id', () => {
  expect(
    tagOf(doc({ drupal_internal__vid: 9, drupal_internal__nid: 23 }))
  ).toBe('node:23')
  expect(
    tagOf(
      doc(
        { drupal_internal__revision_id: 9, drupal_internal__id: 4 },
        'block_content--basic'
      )
    )
  ).toBe('block_content:4')
  // A config entity, one Drupal gives only a label of, and no document.
  expect(tagOf(doc({ drupal_internal__id: 'claro' }))).toBe(null)
  expect(tagOf('<html>')).toBe(null)
  // One that may be read, with no id to tell its tag by.
  expect(tagOf(doc({ display_name: 'Ed' }))).toBe(true)
  expect(tagOf(doc(undefined))).toBe(true)
})

test('a renamed type is asked for where the index says it is', async () => {
  const index = JSON.stringify({
    links: {
      self: { href: 'http://drupal.test/jsonapi' },
      'order--default': 'http://drupal.test/shop/jsonapi/orders/default',
    },
  })
  const { asked, drupalUrl, stop } = await drupal(() => 200, index)
  const readTag = createReader({ drupalUrl: `${drupalUrl}shop` })
  // In a folder of its host, Drupal has no index at the address asked here.
  await readTag({ type: 'order--default', id })
  expect(asked.pop()[0]).toBe(`/shop/jsonapi/order/default/${id}`)
  const atRoot = createReader({ drupalUrl })
  await atRoot({ type: 'order--default', id })
  expect(asked.pop()[0]).toBe(`/jsonapi/orders/default/${id}`)
  await stop()
})

test('a purge of everything ends what visitors share', async () => {
  const { asked, drupalUrl, stop } = await drupal(() => 200)
  const readTag = createReader({ drupalUrl })
  await readTag(topic)
  readTag.purged([])
  await readTag(topic)
  expect(asked).toHaveLength(2)
  await stop()
})

test('keeps no more than so many answers for visitors, the newest ones', async () => {
  const { asked, drupalUrl, stop } = await drupal(() => 200)
  const readTag = createReader({ drupalUrl, keep: 2 })
  const uuids = ['1', '2', '3'].map((n) => id.replace(/23$/, `0${n}`))
  for (const uuid of uuids) await readTag({ ...topic, id: uuid })
  await readTag({ ...topic, id: uuids[2] })
  expect(asked).toHaveLength(3)
  await readTag({ ...topic, id: uuids[0] })
  expect(asked).toHaveLength(4)
  await stop()
})
