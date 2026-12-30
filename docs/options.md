# Options

Every option goes under `sockets` in `nuxt.config.js`, and all are optional.

| Option              | Default                         |                                                                                                           |
| ------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `path`              | `/_sockets`                     | Where the socket listens; the purge endpoint is `<path>/purge`                                            |
| `origin`            | the page's host                 | Where the browser opens the socket, when that is another host                                             |
| `handlers`          | none                            | A file exporting `(options) => ({ kind: handler })`                                                       |
| `drupalUrl`         | `druxt.baseUrl`                 | Where Drupal is, for sign-ins and who may read a resource                                                 |
| `secret`            | `DRUXT_SOCKETS_SECRET`          | The purge endpoint's secret; without one there is no endpoint                                             |
| `ignore`            | Drupal's bookkeeping tags       | Tags no page hears about                                                                                  |
| `refresh`           | `true`                          | Refetch what a page shows of a purge                                                                      |
| `resumeOnReload`    | `false`                         | A page that loads again goes on as the same person; see [the rules](channels.md#connections-and-sign-ins) |
| `tags`              | none                            | Other tags and the types they change; see [Live updates](live-updates.md#tags-that-arent-an-entitys-own)  |
| `whoIs`             | Drupal's userinfo               | `(drupalUrl, token) => account or null`, such as `accountOf`                                              |
| `address`           | see [Limits](hosting.md#limits) | `(req) => address`, for the limit on sockets                                                              |
| `server`            | `true`                          | Attach to the server Nuxt runs                                                                            |
| `name`              | Drupal's name, else none        | `(user, client) => name`, for every person                                                                |
| `rolesClaim`        | `roles`                         | The userinfo claim with Drupal roles                                                                      |
| `describe`          | hides names from visitors       | `(person, viewer) => person or null`, for each viewer                                                     |
| `origins`           | any                             | Origins a socket may open from: a list or `(origin, req) =>`                                              |
| `perMessageDeflate` | `false`                         | Compress frames; see [Compression](hosting.md#compression)                                                |
| `readTag`           | asks Drupal                     | `(resource, reader) => tag or null`; see [Live updates](live-updates.md#another-sign-in)                  |
| `limits`            | see below                       | The numbers below, by name                                                                                |

## `limits`

| Name                | Default  |                                                       |
| ------------------- | -------- | ----------------------------------------------------- |
| `maxPerAddress`     | `20`     | Sockets open from one address                         |
| `messagesPerSecond` | `20`     | Messages from one socket, with twice that in a burst  |
| `checksPerMinute`   | `5`      | Sign-in checks for one socket                         |
| `recheckMs`         | `300000` | How often a signed-in socket's token is checked again |

`attachSockets` takes these as options of its own, beside the others.
