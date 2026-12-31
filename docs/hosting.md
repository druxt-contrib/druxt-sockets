# Hosting

- [Where it runs](#where-it-runs)
- [Behind a proxy](#behind-a-proxy)
- [On another host](#on-another-host)
- [Your own server](#your-own-server)
- [Limits](#limits)
- [Compression](#compression)

## Where it runs

Nothing new runs in Drupal, and there is no second server: the socket is part
of the Node process that serves the site.

| Site                                             | The socket                                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `nuxt dev`, `nuxt start`                         | On the site's own port, at `/_sockets`                                                                                                  |
| A Node server of its own, with a generated build | The same, once it calls [`attachSockets`](#your-own-server)                                                                             |
| Static files only                                | Nowhere to run. Pages keep trying to connect, so leave the module out, or run the socket elsewhere and set [`origin`](#on-another-host) |

Without a socket, the page works as it did: it shows what Drupal had when it
was opened, `people` is empty, and `$sockets.send()` returns `false`.

## Behind a proxy

A proxy in front has to pass WebSockets on. In nginx, for the socket's path:

```nginx
location /_sockets {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

## On another host

The socket opens on the page's own host. A site whose pages come through a
CDN that drops WebSockets opens it elsewhere with the `origin` option, or at
run time with `socketsOrigin` in the public runtime config, which a generated
page carries:

```js
publicRuntimeConfig: {
  socketsOrigin: process.env.SOCKETS_ORIGIN, // https://live.example.com
}
```

## Your own server

A site that serves Nuxt from its own Node server attaches the sockets itself
and turns off the module's:

```js
const { attachSockets, purgeHandler } = require('@druxt-contrib/sockets/server')

const sockets = attachSockets(server, { drupalUrl, handlers })
const purge = purgeHandler(sockets, { secret: process.env.DRUXT_SOCKETS_SECRET })
// Route POST /_sockets/purge to `purge(req, res)`.
```

```js
// nuxt.config.js
sockets: {
  server: false
}
```

## Limits

A socket that keeps sending past its rate is closed, and an address past its
socket limit is refused with a 429. The address is the socket's own. When that is
on a private network it is a router's, and the address is the last public one
in `X-Forwarded-For`, which the router adds. A CDN with public addresses of its
own needs an `address(req)`, or its visitors share one limit. At most 5,000 checks of who may read what wait for Drupal at once, for up to 30
seconds. The rest are refused, so those pages don't hear of that change. A token already checked on a socket is
not checked with Drupal again. State lives in one Node process. More than one needs a shared broker, which
this module does not provide.

## Compression

Frames are not compressed unless `perMessageDeflate` is set. A browser
offers `permessage-deflate` on every socket, and whether it is on is settled
in the upgrade's `Sec-WebSocket-Extensions` headers. A proxy in front of the
socket, such as a second app forwarding the path, has to pass those headers
through both ways, or strip `Sec-WebSocket-Extensions` from the request, or
the browser closes the socket on the first frame it cannot read.
