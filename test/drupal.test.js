/**
 * @jest-environment node
 */
const { createDrupal, accountOf } = require('../src/server/drupal')

/** A fetch that answers from a script, and keeps what it was asked. */
const fakeFetch = (answers) => {
  const calls = []
  const request = jest.fn(async (url, init = {}) => {
    calls.push({ url: String(url), ...init })
    const next = answers.shift()
    if (next instanceof Error) throw next
    const { status = 200, body = {} } = next || {}
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (body instanceof Error) throw body
        return body
      },
    }
  })
  request.calls = calls
  return request
}

const token = (access_token, expires_in = 300) => ({
  body: { access_token, expires_in },
})

describe('createDrupal', () => {
  test('needs the consumer', () => {
    expect(() => createDrupal({ drupalUrl: 'https://d.test' })).toThrow(
      TypeError
    )
  })

  test('reads and writes as the consumer, keeping its token', async () => {
    let at = 1000
    const fetch = fakeFetch([
      token('t1'),
      { body: { data: { id: '1' } } },
      { status: 204 },
      { body: { data: [] } },
    ])
    const drupal = createDrupal({
      drupalUrl: 'https://d.test',
      clientId: 'hub',
      clientSecret: 's',
      fetch,
      now: () => at,
    })
    expect(await drupal.get('/jsonapi/node/article/1')).toEqual({
      data: { id: '1' },
    })
    const [grant, read] = fetch.calls
    expect(grant.url).toBe('https://d.test/oauth/token')
    expect(grant.body).toContain('grant_type=client_credentials')
    expect(grant.body).toContain('client_id=hub')
    expect(grant.body).toContain('scope=hub')
    expect(read.headers.Authorization).toBe('Bearer t1')
    expect(read.headers.Accept).toBe('application/vnd.api+json')
    expect(read.body).toBeUndefined()

    expect(
      await drupal.patch('/jsonapi/node/article/1', { data: { id: '1' } })
    ).toEqual({})
    const write = fetch.calls[2]
    expect(write.method).toBe('PATCH')
    expect(write.headers['Content-Type']).toBe('application/vnd.api+json')
    expect(JSON.parse(write.body)).toEqual({ data: { id: '1' } })

    // The token is reused until shortly before it expires.
    at += 300 * 1000 - 31000
    await drupal.get('/jsonapi/node/article')
    expect(fetch.calls).toHaveLength(4)
  })

  test('fetches a new token once when Drupal has forgotten it', async () => {
    const fetch = fakeFetch([
      token('t1'),
      { status: 401 },
      token('t2'),
      { body: { data: {} } },
      { status: 401 },
      token('t3'),
      {
        status: 403,
        body: { errors: [{ title: 'Forbidden', detail: 'Not yours.' }] },
      },
    ])
    const drupal = createDrupal({
      drupalUrl: 'https://d.test',
      clientId: 'hub',
      clientSecret: 's',
      fetch,
    })
    await drupal.post('/jsonapi/node/article', { data: {} })
    expect(fetch.calls.map((c) => c.headers.Authorization)).toEqual([
      undefined,
      'Bearer t1',
      undefined,
      'Bearer t2',
    ])
    await expect(drupal.delete('/jsonapi/node/article/1')).rejects.toThrow(
      'Not yours.'
    )
  })

  test('a token Drupal refuses, and an answer with no detail, are errors', async () => {
    const refused = createDrupal({
      drupalUrl: 'https://d.test',
      clientId: 'hub',
      clientSecret: 's',
      fetch: fakeFetch([
        { status: 400, body: { errors: [{ title: 'Bad client' }] } },
      ]),
    })
    await expect(refused.get('/jsonapi')).rejects.toThrow('Bad client')
    const blank = createDrupal({
      drupalUrl: 'https://d.test',
      clientId: 'hub',
      clientSecret: 's',
      fetch: fakeFetch([token('t'), { status: 500, body: new Error('html') }]),
    })
    await expect(blank.get('/jsonapi')).rejects.toThrow('Drupal answered 500')
  })
})

describe('accountOf', () => {
  const bearer = 'a'.repeat(40)

  test('the userinfo, with the roles the debug route proves', async () => {
    const fetch = fakeFetch([
      { body: { sub: '1', preferred_username: 'op' } },
      { body: { roles: ['operator', 7, 'authenticated'] } },
    ])
    expect(await accountOf('https://d.test', bearer, { fetch })).toEqual({
      sub: '1',
      preferred_username: 'op',
      roles: ['operator', 'authenticated'],
    })
    expect(fetch.calls.map((c) => c.url)).toEqual([
      'https://d.test/oauth/userinfo',
      'https://d.test/oauth/debug',
    ])
    expect(fetch.calls[1].headers.Authorization).toBe(`Bearer ${bearer}`)
  })

  test('no roles for an account the debug route refuses', async () => {
    const fetch = fakeFetch([{ body: { sub: '2' } }, { status: 403 }])
    expect(await accountOf('https://d.test', bearer, { fetch })).toEqual({
      sub: '2',
      roles: [],
    })
    const broken = fakeFetch([{ body: { sub: '2' } }, new Error('down')])
    expect(
      await accountOf('https://d.test', bearer, { fetch: broken })
    ).toEqual({
      sub: '2',
      roles: [],
    })
    const odd = fakeFetch([
      { body: { sub: '2' } },
      { body: new Error('not json') },
    ])
    expect(await accountOf('https://d.test', bearer, { fetch: odd })).toEqual({
      sub: '2',
      roles: [],
    })
  })

  test('nobody for a bad token, a dead one, or an answer that is not one', async () => {
    expect(
      await accountOf('https://d.test', 'short', { fetch: fakeFetch([]) })
    ).toBe(null)
    expect(await accountOf('', bearer, { fetch: fakeFetch([]) })).toBe(null)
    for (const answers of [
      [{ status: 401 }],
      [new Error('down')],
      [{ body: new Error('html') }],
      [{ body: { name: 'no sub' } }],
    ]) {
      expect(
        await accountOf('https://d.test', bearer, { fetch: fakeFetch(answers) })
      ).toBe(null)
    }
  })
})
