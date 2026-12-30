# Rooms and live resources

`createRooms` and `createLive`, from `@druxt-contrib/sockets/server`, write
common kinds of [handler](channels.md#handlers).

- [Rooms by code](#rooms-by-code)
- [Live resources](#live-resources)

## Rooms by code

A room is a channel people meet in by a short code, as a cook-along or a
shop-together does. `createRooms` mints the codes, from a random source
nobody can predict, keeps a secret for each room when asked, and ends a
room nobody joins in time or that has stood empty. Its `handler` is a
handler for the rooms' channels, with the room handed to each hook:

```js
const { createRooms } = require('@druxt-contrib/sockets/server')

module.exports = () => {
  const rooms = createRooms({ kind: 'room', length: 4, secrets: true })
  return {
    room: rooms.handler({
      presence: true,
      create: (hub, client, payload) => ({ title: String(payload.title || '') }),
      join: (hub, channel, client, payload, room) => hub.send(client, 'room', channel, room.data),
      message: (hub, channel, client, type, payload, room) => {
        if (type === 'step') hub.broadcast(channel, 'step', payload)
      },
    }),
  }
}
```

A browser creates a room on `room:new` and gets its code and secret back,
then joins `room:CODE` with the secret, which the link it shares carries:

```js
const lobby = this.$sockets.room('room:new')
lobby.on('created', ({ payload: { code, secret } }) => {
  this.room = this.$sockets.room(`room:${code}`, { secret })
})
lobby.send('create', { title })
```

A message sent before the socket is open is lost. Send `create` from something
the visitor does, such as a button that is disabled until
`$sockets.state.connected`. [In the browser](channels.md#in-the-browser) has
the rule.

Options: `kind` (`room`), `length` of a code (4), `secrets` (false), `max`
rooms at once (200), `unjoinedMs` (10 minutes) and `emptyMs` (15 minutes),
after which a room nobody joined, or nobody is left in, ends. The members of a
room that `end` closes hear `ended` and are taken out of it, and `leave` runs for each. `open(data)`, `get`, `has`, `end`, `codes()` and `size` work
outside the handler too. Rooms live in memory: a restart or a regenerate
ends every room, and a site that must keep them puts them in Drupal.

## Live resources

A channel can follow something in Drupal by its cache tags. When a purge
names one of them, the hub reads it again and sends it to the channel, so a
room shows an order, a stock level or a page as Drupal has it now, without
any browser asking. `createLive` keeps the followings and does the reading;
its `handler` wraps a handler with the `onTags` hook and drops a following
when its channel empties.

```js
const { createLive } = require('@druxt-contrib/sockets/server')

module.exports = ({ drupalUrl, log }) => {
  const live = createLive({ log })
  const read = (uuid) => () =>
    fetch(`${drupalUrl}/jsonapi/node/article/${uuid}`).then((r) => {
      // An error is JSON too, and not for the channel.
      if (!r.ok) throw new Error(`Drupal answered ${r.status}.`)
      return r.json()
    })
  return {
    article: live.handler({
      retain: ['resource'],
      join(hub, channel) {
        const uuid = channel.slice('article:'.length)
        if (!live.following(channel)) {
          live.follow(channel, { tags: ['node_list:article'], read: read(uuid) })
          live.push(hub, channel)
        }
      },
    }),
  }
}
```

`follow(channel, { tags, read, type })` takes the tags as a list, a RegExp
or a function of one tag, a `read` that returns the payload to send, and
the message type, `resource` by default. `push(hub, channel)` reads and
sends now, as on a join; with `retain`, whoever joins next gets the latest. Reads of one channel never overlap: a purge during a read
reads again after it, once. A read that fails is logged and the channel
keeps what it had. Write `read` with a Druxt client, or with a plain `fetch`, which Node has from version 18
and which Node 16 has to import. [An
account for the server](drupal-setup.md#an-account-for-the-server) works too.

Everyone in the channel gets what `read` returns. When not everyone may see
it, give the handler an `authorize`, above all when the hub reads as its own
account.
