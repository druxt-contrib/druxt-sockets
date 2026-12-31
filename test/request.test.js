/**
 * @jest-environment node
 */
/* global globalThis */
const http = require('http')
const https = require('https')
const {
  addressOf,
  defaultFetch,
  drupalPath,
  nodeFetch,
} = require('../src/server/request')

test('a path stays in the folder Drupal is in', () => {
  const at = (...args) => String(drupalPath(...args))
  expect(at('http://d.test', '/jsonapi')).toBe('http://d.test/jsonapi')
  expect(at('http://d.test/cms/', '/jsonapi')).toBe('http://d.test/cms/jsonapi')
  expect(at('http://d.test/cms//', '/jsonapi')).toBe(
    'http://d.test/cms/jsonapi'
  )
  expect(at('http://d.test', 'http://d.test/x')).toBe('http://d.test/x')
})

test('a fetch for a Node with none', async () => {
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      if (req.url === '/hang') return
      res.statusCode = req.url === '/no' ? 403 : 200
      res.end(JSON.stringify([req.method, req.headers.accept, body]))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const { fetch } = globalThis
  delete globalThis.fetch
  const answer = await defaultFetch(new URL(url), {
    method: 'POST',
    headers: { Accept: 'a/b' },
    body: 'é',
  })
  expect(answer).toMatchObject({ ok: true, status: 200 })
  await expect(answer.json()).resolves.toEqual(['POST', 'a/b', 'é'])
  expect(await nodeFetch(`${url}/no`)).toMatchObject({ ok: false, status: 403 })
  globalThis.fetch = jest.fn(() => 'own')
  expect(await defaultFetch(url)).toBe('own')
  globalThis.fetch = fetch

  // One that says nothing for too long.
  const { request } = http
  const spy = jest.spyOn(http, 'request').mockImplementation((...args) => {
    const req = request(...args)
    setTimeout(() => req.emit('timeout'), 20)
    return req
  })
  await expect(nodeFetch(`${url}/hang`)).rejects.toThrow('did not answer')
  spy.mockRestore()
  await new Promise((resolve) => server.close(resolve))
})

test('picks the transport by scheme', () => {
  const req = { on: () => {}, end: () => {} }
  const spy = jest.spyOn(https, 'request').mockReturnValue(req)
  nodeFetch('https://d.test')
  expect(spy).toHaveBeenCalled()
  spy.mockRestore()
})

describe('addressOf', () => {
  const from = (remoteAddress, forwarded) =>
    addressOf({
      headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
      socket: { remoteAddress },
    })

  test('the last public hop, when a router passed the request on', () => {
    // The client wrote the first; the router in front added the second.
    expect(from('10.0.0.1', '9.9.9.9, 1.2.3.4')).toBe('1.2.3.4')
    expect(from('::ffff:172.18.0.2', '1.2.3.4, 192.168.0.4')).toBe('1.2.3.4')
    expect(from('100.64.0.1', '1.2.3.4, 169.254.1.1')).toBe('1.2.3.4')
    // All of them inside: the last one is as near as it gets.
    expect(from('127.0.0.1', '10.0.0.2, 10.0.0.3')).toBe('10.0.0.3')
    expect(from('fd00::1')).toBe('fd00::1')
  })

  test('the socket itself, when it came straight from the internet', () => {
    expect(from('8.8.8.8', '1.2.3.4')).toBe('8.8.8.8')
    expect(from('2001:db8::1', '1.2.3.4')).toBe('2001:db8::1')
    expect(addressOf({ headers: {} })).toBe('')
  })
})
