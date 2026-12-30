# Troubleshooting

The server logs what goes wrong in a handler to the output of the Node process,
after `druxt-sockets:`.

- [The socket doesn't open](#the-socket-doesnt-open)
- [A page doesn't change](#a-page-doesnt-change)
- [People and channels](#people-and-channels)

## The socket doesn't open

### Nothing listens at `/_sockets`

List the module under `modules` in `nuxt.config.js`. Under `buildModules` it
isn't there when `nuxt start` runs. A site of static files has no Node server,
so [Hosting](hosting.md#where-it-runs) shows where else the socket can run.

### The upgrade is answered with a page

A proxy in front doesn't pass WebSockets on. [Hosting](hosting.md#behind-a-proxy)
has the settings for nginx.

### `403 Forbidden`

The page's origin isn't one the `origins` option allows.

### `429 Too Many Requests`

One address has too many sockets open. Behind a CDN, every visitor can look
like one address. [Limits](hosting.md#limits) covers the `address` option.

### The socket closes on its first message

A proxy drops the headers that settle compression. Turn `perMessageDeflate`
off, or see [Compression](hosting.md#compression).

### `Cannot find module 'ws'`

The app has a packed copy of this module as a `file:` dependency, and npm
linked it. Put `install-links=true` in the app's `.npmrc` and install again, so
that npm copies the package into the app's own `node_modules`.

## A page doesn't change

Look at the status Drupal's HTTP purger gets from `/_sockets/purge`:

| Status                | Why                                                              |
| --------------------- | ---------------------------------------------------------------- |
| `204`                 | The site has the purge                                           |
| `403`                 | `X-Druxt-Sockets-Secret` isn't the site's `DRUXT_SOCKETS_SECRET` |
| `404`, or a Nuxt page | The site was started without a secret, so there is no endpoint   |
| `405`                 | The request wasn't a `POST`                                      |
| `503`                 | No socket server is attached yet                                 |

After a `204`, check these:

- **Who is reading.** A page hears of an entity only when its reader may read
  it from JSON:API. [Who hears of a change](live-updates.md#who-hears-of-a-change)
  has the rules.
- **Where Drupal is.** Without `drupalUrl` or `druxt.baseUrl`, no page hears
  of an entity.
- **The tag.** Some resources need the `tags` option. See
  [Tags that aren't an entity's own](live-updates.md#tags-that-arent-an-entitys-own).
- **How the page gets its data.** A page with a `fetch()` of its own listens
  for the change, as [Live updates](live-updates.md#data-the-page-fetches-itself)
  shows.

## People and channels

### A signed-in person has no name

By default, a visitor who isn't signed in sees no names and no roles. The
`describe` option changes that. [Presence](presence.md#who-is-who) has the
rules.

### `roles` is empty

Drupal doesn't send roles until a module adds the claim. See
[Drupal setup](drupal-setup.md#roles-in-the-sign-in).

### `DruxtSockets` renders nothing in production

It has no theme component for the channel's kind and no slot. Open the page in
`nuxt dev` to see the component names it accepts.
