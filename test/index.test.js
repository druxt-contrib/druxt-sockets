import { readFileSync } from 'fs'
import { resolve } from 'path'
import DruxtSocketsModule from '../src'
const server = require('../src/server')

/** A module container stand-in that records what the module asks of Nuxt. */
const container = (options = {}) => {
  const hooks = {}
  return {
    hooks,
    addPlugin: jest.fn(),
    addServerMiddleware: jest.fn(),
    nuxt: {
      hook: jest.fn((name, fn) => {
        hooks[name] = fn
      }),
      resolver: { resolvePath: (p) => resolve(__dirname, p) },
    },
    options: { build: {}, ...options },
  }
}

describe('DruxtSocketsModule', () => {
  beforeAll(() => {
    jest.spyOn(server, 'attachSockets').mockImplementation(() => ({}))
  })
  afterAll(() => server.attachSockets.mockRestore())
  const env = process.env.DRUXT_SOCKETS_SECRET
  afterEach(() => {
    process.env.DRUXT_SOCKETS_SECRET = env
    server.attachSockets.mockClear()
  })

  test('adds the client plugin, the components and the package to transpile', () => {
    const mock = container()
    DruxtSocketsModule.call(mock)
    expect(mock.addPlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        fileName: 'druxt-sockets/plugin.js',
        mode: 'client',
        options: {
          client: expect.stringMatching(/runtime\/client\.js$/),
          path: '/_sockets',
          refresh: true,
        },
      })
    )
    expect(mock.addPlugin).toHaveBeenCalledWith({
      src: expect.stringMatching(/templates\/directive\.js$/),
      fileName: 'druxt-sockets/directive.js',
      options: {
        directive: expect.stringMatching(/runtime\/directive\.js$/),
      },
    })
    expect(mock.options.alias['@druxt-contrib/sockets/mixins']).toMatch(
      /runtime\/mixins\.js$/
    )
    expect(mock.options.build.transpile).toEqual(['@druxt-contrib/sockets'])
    const dirs = []
    mock.hooks['components:dirs'](dirs)
    expect(dirs).toHaveLength(1)

    // Called twice, the package is listed once.
    DruxtSocketsModule.call(mock)
    expect(mock.options.build.transpile).toEqual(['@druxt-contrib/sockets'])
  })

  test('its plugins compile whatever the path of the site', () => {
    // As Nuxt does, with lodash's templates.
    const render = (file, options) =>
      readFileSync(resolve(__dirname, '../templates', file), 'utf8').replace(
        /<%=(.*?)%>/g,
        // eslint-disable-next-line no-new-func
        (_, code) => new Function('options', `return ${code}`)(options)
      )
    for (const path of ["/work/dev's/client.js", 'C:\\new\\client.js']) {
      const options = { client: path, directive: path }
      for (const file of ['plugin.js', 'directive.js']) {
        const [, from] = render(file, options).match(/^import \{.*from (.*)$/m)
        // eslint-disable-next-line no-new-func
        expect(new Function(`return ${from}`)()).toBe(path)
      }
    }
  })

  test('mounts the purge endpoint only with a secret', () => {
    delete process.env.DRUXT_SOCKETS_SECRET
    const without = container()
    DruxtSocketsModule.call(without)
    expect(without.addServerMiddleware).not.toHaveBeenCalled()

    const withOption = container({ sockets: { path: '/_live' } })
    DruxtSocketsModule.call(withOption, { secret: 's' })
    expect(withOption.addServerMiddleware).toHaveBeenCalledWith(
      // Beside the socket, which knows no `router.base` either.
      expect.objectContaining({ path: '/_live/purge', prefix: false })
    )

    process.env.DRUXT_SOCKETS_SECRET = 'from-env'
    const withEnv = container()
    DruxtSocketsModule.call(withEnv)
    expect(withEnv.addServerMiddleware).toHaveBeenCalled()
  })

  test('attaches to the server Nuxt listens on, with the site handlers', () => {
    const mock = container({
      druxt: { baseUrl: 'https://drupal.test', endpoint: '/api' },
    })
    const name = () => 'x'
    const readTag = () => null
    const whoIs = () => null
    const address = () => ''
    const tags = { 'shop:stock': ['node--product'] }
    DruxtSocketsModule.call(mock, {
      handlers: 'fixtures/handlers.js',
      name,
      readTag,
      whoIs,
      address,
      tags,
      rolesClaim: 'grants',
      origins: ['https://cms.test'],
    })
    const http = {}
    mock.hooks.listen(http)
    const [target, options] = server.attachSockets.mock.calls[0]
    expect(target).toBe(http)
    expect(options.drupalUrl).toBe('https://drupal.test')
    expect(options).toMatchObject({
      name,
      readTag,
      whoIs,
      address,
      tags,
      endpoint: '/api',
      rolesClaim: 'grants',
      origins: ['https://cms.test'],
    })
    expect(options.handlers).toEqual({
      room: { drupalUrl: 'https://drupal.test', log: options.log },
    })
    const write = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    options.log('hello')
    expect(write).toHaveBeenCalledWith('druxt-sockets: hello\n')
    write.mockRestore()
  })

  test('takes a handlers file with a default export, and none at all', () => {
    const esm = container()
    DruxtSocketsModule.call(esm, {
      handlers: 'fixtures/handlers-esm.js',
      drupalUrl: 'https://other.test',
    })
    esm.hooks.listen({})
    expect(server.attachSockets.mock.calls[0][1].handlers).toEqual({
      game: 'https://other.test',
    })

    const none = container()
    DruxtSocketsModule.call(none)
    none.hooks.listen({})
    expect(server.attachSockets.mock.calls[1][1].handlers).toEqual({})
  })

  test('a handlers file that is an ES module is loaded by Nuxt', () => {
    const mock = container()
    mock.nuxt.resolver.requireModule = jest.fn(() => ({
      default: () => ({ room: {} }),
    }))
    DruxtSocketsModule.call(mock, { handlers: 'fixtures/handlers-module.js' })
    mock.hooks.listen({})
    expect(server.attachSockets.mock.calls[0][1].handlers).toEqual({ room: {} })

    // Any other fault is the file's own, and is said as it is.
    const broken = container()
    DruxtSocketsModule.call(broken, { handlers: 'fixtures/handlers-broken.js' })
    expect(() => broken.hooks.listen({})).toThrow('A fault of its own')
  })

  test('leaves the server alone when the site runs its own', () => {
    const mock = container()
    DruxtSocketsModule.call(mock, { server: false, secret: 's' })
    expect(mock.hooks.listen).toBeUndefined()
    expect(mock.addServerMiddleware).not.toHaveBeenCalled()
    expect(mock.addPlugin).toHaveBeenCalled()
  })
})
