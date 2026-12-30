const { join, resolve } = require('path')
const server = require('./server')

/** Drupal's bookkeeping tags: no page shows a token or a session. */
const BOOKKEEPING = /^(oauth2_token|consumer|session)(_list)?(:|$)/

/**
 * Nuxt 2 module: a WebSocket beside the site for live updates and presence.
 *
 * Under `nuxt dev` and `nuxt start` it attaches to Nuxt's own server. A site
 * that runs its own server calls `attachSockets` from
 * `@druxt-contrib/sockets/server` instead, and sets `server: false`.
 *
 * Options, from `sockets` in nuxt.config or the module's own:
 * - `path`: where the socket listens (`/_sockets`); the purge endpoint is
 *   `<path>/purge`.
 * - `origin`: another host the browser opens the socket on, such as one
 *   beside a CDN that drops WebSockets; the page's own by default. At run
 *   time, `socketsOrigin` in the public runtime config does the same.
 * - `handlers`: a file exporting `({ drupalUrl, log }) => ({ kind: handler })`,
 *   for channels of the site's own.
 * - `drupalUrl`: where a signed-in visitor's token is checked; `baseUrl` from the druxt
 *   options by default.
 * - `secret`: the purge endpoint's shared secret, else
 *   `DRUXT_SOCKETS_SECRET`. No secret, no endpoint.
 * - `resumeOnReload`: a page that loads again in its tab goes on as the same
 *   person (false). See docs/channels.md before setting it.
 * - `refresh`: refetch what a page shows of a purge (true).
 * - `server`: attach to Nuxt's server (true).
 * - `limits`: `maxPerAddress`, `messagesPerSecond`, `checksPerMinute` and
 *   `recheckMs`, for the server's defaults of 20, 20, 5 and five minutes.
 * - `name`, `describe`, `rolesClaim`, `origins`, `whoIs`, `address`,
 *   `readTag`, `tags` and `perMessageDeflate`: identity, origins, who hears
 *   of a change and compression, as `attachSockets` takes them.
 */
/**
 * A site's handlers file. Node's own `require` first, so that it has the same
 * `@druxt-contrib/sockets/server` as this module, then Nuxt's for ES modules.
 */
const load = (nuxt, file) => {
  try {
    return require(file)
  } catch (e) {
    if (e.code !== 'ERR_REQUIRE_ESM' && !(e instanceof SyntaxError)) throw e
    return nuxt.resolver.requireModule(file)
  }
}

function DruxtSocketsModule(moduleOptions = {}) {
  const options = {
    path: server.DEFAULT_PATH,
    refresh: true,
    server: true,
    ...(this.options.sockets || {}),
    ...moduleOptions,
  }
  const drupalUrl =
    options.drupalUrl || (this.options.druxt || {}).baseUrl || undefined
  const secret = options.secret || process.env.DRUXT_SOCKETS_SECRET

  this.options.build.transpile = this.options.build.transpile || []
  if (!this.options.build.transpile.includes('@druxt-contrib/sockets')) {
    this.options.build.transpile.push('@druxt-contrib/sockets')
  }

  this.addPlugin({
    src: resolve(__dirname, '../templates/plugin.js'),
    fileName: 'druxt-sockets/plugin.js',
    mode: 'client',
    options: {
      // By path: webpack 4 ignores the package's `exports` map.
      client: resolve(__dirname, 'runtime/client.js'),
      path: options.path,
      origin: options.origin,
      refresh: options.refresh,
      resumeOnReload: options.resumeOnReload,
    },
  })

  // Without the server: the main entry is this module, `ws` and all.
  this.options.alias = this.options.alias || {}
  this.options.alias['@druxt-contrib/sockets/mixins'] = resolve(
    __dirname,
    'runtime/mixins.js'
  )

  this.addPlugin({
    src: resolve(__dirname, '../templates/directive.js'),
    fileName: 'druxt-sockets/directive.js',
    options: { directive: resolve(__dirname, 'runtime/directive.js') },
  })

  this.nuxt.hook('components:dirs', (dirs) => {
    dirs.push({ path: join(__dirname, 'components') })
  })

  if (!options.server) return

  if (secret) {
    this.addServerMiddleware({
      path: `${options.path}/purge`,
      // Beside the socket, which is not under `router.base`.
      prefix: false,
      handler: server.purgeHandler(server.current, {
        secret,
        ignore: options.ignore || BOOKKEEPING,
      }),
    })
  }

  const log = (message) => process.stdout.write(`druxt-sockets: ${message}\n`)

  this.nuxt.hook('listen', (http) => {
    let handlers = {}
    if (options.handlers) {
      const file = this.nuxt.resolver.resolvePath(options.handlers)
      const factory = load(this.nuxt, file)
      handlers = (factory.default || factory)({ drupalUrl, log })
    }
    server.attachSockets(http, {
      path: options.path,
      drupalUrl,
      handlers,
      ...(options.limits || {}),
      name: options.name,
      describe: options.describe,
      rolesClaim: options.rolesClaim,
      origins: options.origins,
      perMessageDeflate: options.perMessageDeflate,
      endpoint: (this.options.druxt || {}).endpoint,
      readTag: options.readTag,
      tags: options.tags,
      whoIs: options.whoIs,
      address: options.address,
      log,
    })
  })
}

module.exports = DruxtSocketsModule
module.exports.BOOKKEEPING = BOOKKEEPING
module.exports.meta = require('../package.json')
