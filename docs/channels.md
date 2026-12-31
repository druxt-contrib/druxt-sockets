# Channels

A channel is `kind:key`, such as `room:ABCD`. The component and the directive
put one on a page, and a handler on the server decides what it does.

- [On the page](#on-the-page)
- [The directive](#the-directive)
- [Handlers](#handlers)
- [In the browser](#in-the-browser)
- [Connections and sign-ins](#connections-and-sign-ins)

## On the page

`DruxtSockets` is a Druxt module for one channel of any kind, the current
page's by default.

```vue
<DruxtSockets :channel="`room:${code}`" />
```

A channel that asks for something before it lets anyone in, such as a room's
secret, gets it from `payload`. The theme component does not see it.

```vue
<DruxtSockets :channel="`room:${code}`" :payload="{ secret }" />
```

Its theme component is found the Druxt way: `DruxtSocketsRoom` for a `room:`
channel, else `DruxtSocketsDefault`, from `components/druxt/sockets/`. It
receives these props, which `DruxtSocketsMixin` declares:

| Prop                  |                                                               |
| --------------------- | ------------------------------------------------------------- |
| `channel`             | The channel, `kind:key`                                       |
| `kind`, `channelKey`  | The parts either side of the first colon                      |
| `activity`            | This visitor's activity, as given to the component            |
| `self`, `connected`   | This visitor's id, and whether the socket is open             |
| `people`              | Who is in the channel; see [Presence](presence.md#who-is-who) |
| `messages`            | The latest payload of each message type on the channel        |
| `send(type, payload)` | Sends a message on the channel                                |

```vue
<!-- components/druxt/sockets/Room.vue -->
<template>
  <button @click="send('wave', {})">{{ people.length }} here</button>
</template>

<script>
import { DruxtSocketsMixin } from '@druxt-contrib/sockets/mixins'
export default { mixins: [DruxtSocketsMixin] }
</script>
```

A default slot takes the same data instead:

```vue
<DruxtSockets channel="room:ABCD">
  <template #default="{ messages, send }">…</template>
</DruxtSockets>
```

Without either, it renders Druxt's debug output in development and nothing in
production.

## The directive

`v-druxt-sockets` puts a channel on an element. Each of the channel's messages
arrives as a `druxt-sockets:<type>` event on the element, with the payload as
`detail`, and `data-druxt-sockets-connected` is set while the socket is open.
`v-druxt-sockets:send.<event>` sends each DOM event of that name as a message:
a form's fields for `submit`, without leaving the page, else the event's
`detail`. A field with several values is sent as an array. A `detail` that is
an array, or not an object, is sent as `{ detail }`, and an event without one,
or with `null`, sends `{}`.

```vue
<section v-druxt-sockets="`room:${code}`" @druxt-sockets:wave="onWave">
  <form v-druxt-sockets:send.submit="`room:${code}`">
    <input name="text" />
  </form>
</section>
```

A modifier is the activity: `v-druxt-sockets.editing`.

## Handlers

A handlers file exports a function that returns a handler for each kind of
channel. It is called with `drupalUrl` and `log`, the module's logger. The
server refuses a kind without a handler, apart from `page`.

```js
// server/sockets.js
module.exports = ({ drupalUrl }) => ({
  room: {
    join(hub, channel, client) {
      hub.send(client, 'welcome', channel, { name: client.name })
    },
    message(hub, channel, client, type, payload) {
      if (type === 'wave') hub.broadcastOthers(channel, 'wave', { from: client.name }, client)
    },
  },
})
```

Everything in a handler is optional:

| In a handler                                   | What it does                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------- |
| `authorize(hub, channel, client, payload)`     | Returns `true` to let a client in, or a promise of it                  |
| `join(hub, channel, client, payload)`          | Runs once the client is in, with what it sent                          |
| `message(hub, channel, client, type, payload)` | Answers a message                                                      |
| `leave(hub, channel, client)`                  | Runs when the client goes                                              |
| `resume(hub, channel, client)`                 | Runs when a dropped client comes back                                  |
| `onTags(hub, tags)`                            | Hears the cache tags of every purge, or none for a purge of everything |
| `presence: true`                               | Tells the channel who is there                                         |
| `retain`                                       | Keeps the latest broadcast for whoever joins next                      |

**Check every payload.** It comes from the browser.

A function may be async. When one throws, the server logs it and keeps running,
and the client hears an `error` on the channel.

### Sending

- `hub.send(client, type, channel, payload)` reaches one client.
- `hub.broadcast(channel, type, payload)` reaches the whole channel, the sender
  included.
- `hub.broadcastOthers(channel, type, payload, client)` leaves the sender out.
- `hub.members(channel)` lists who is there.

With `retain: true`, or a list of message types, the hub sends the latest
broadcast of each type to whoever joins, after the handler's `join`. It forgets
them when the channel empties.

### Who may join

`authorize` runs before a client is a member. Any truthy answer lets it in, so
return `true` or `false` and never an object. A refused client gets an `error`
and hears nothing on the channel. What it sends meanwhile
waits for the answer. A room's secret travels in the payload:

```js
room: {
  authorize: (hub, channel, client, { secret }) => {
    const room = rooms.get(channel)
    // No such room and no secret would be equal: `undefined` twice.
    return !!room && !!secret && room.secret === secret
  },
}
```

```js
this.$sockets.join('room:ABCD', { secret })
this.$sockets.subscribe('room:ABCD', fn, { activity: 'cooking', secret })
```

A site that signs in with a cookie reads it from `client.request`, which is
`{ headers, address }`. The cookie is the one the socket opened with, so ask
Drupal whose it is each time. Set [`origins`](options.md) as well: a browser
sends the cookie whichever site opens the socket.

```js
room: {
  authorize: async (hub, channel, client) => {
    const account = await accountOfCookie(client.request.headers.cookie)
    if (account) hub.identify(client, account)
    return !!account
  },
}
```

## In the browser

`$sockets` is on every component:

```js
const off = this.$sockets.subscribe('room:ABCD', ({ type, payload }) => {
  if (type === 'wave') console.log(payload.from)
})
this.$sockets.send('wave', 'room:ABCD')
off()
```

`send` returns whether the message went out. One sent while the socket is down
is lost, so what has to arrive waits for `$sockets.state.connected`, or is sent
again on the next `hello`. `$sockets.disconnect()` closes the socket until
`$sockets.connect()`.

Joins are counted per channel: a component, a directive and a page can share
one, and the server hears `leave` when the last of them ends. What each sends
with its join goes as one payload. `join`, `leave`
and `on(type, fn)` work as well. `join` and `subscribe` take an activity and
anything else the channel's handler wants with the join, which a reconnect
sends again.

A component that joins a channel for a while does it more simply with a room,
which ends its listeners and its join in one call:

```js
const room = this.$sockets.room('room:ABCD', { activity: 'cooking' })
room.on('wave', ({ payload }) => console.log(payload.from))
room.send('wave')
// On destroy:
room.leave()
```

The socket opens once the app is mounted, so what it sets, such as who this
visitor is, differs nowhere between the server's render and the browser's.
`$sockets.ready` settles at that point, for anything else that should wait.

## Connections and sign-ins

A dropped socket reconnects with backoff and resumes as the same person for a
minute, channels and all. One who was signed in has to prove it again: the
page sends its token with the resume, and only the same account, with the
roles it had, goes on. Anyone else is a new person, who joins the page's
channels afresh. The resume token works once, and is in the page's memory
only, so a page that loads again starts as a new person.

Where that costs a visitor something, such as their seat in a game or the cart
they share, set `resumeOnReload: true`. The tab then keeps the token while its
page loads again. Whether that is safe depends on the sign-in:

- A visitor signed in through `druxt-auth`, or named with `hub.identify`, is
  checked as above.
- Where a handler lets a member in on a cookie and does not call
  `hub.identify`, leave this off. The next reader of that tab would go on in
  the member's rooms.

When a visitor signs out, or Drupal no longer takes their token, the server takes the socket
out of every channel and gives it a new id. The page then joins its channels
again, and each `authorize` is asked about who is there now. The server
checks the token that the page sent with Drupal every five minutes; set
`limits: { recheckMs }` for another time, in milliseconds.

A site with a sign-in of its own, such as a session cookie, calls
`hub.identify(client, account)` from a handler. Give the account a `sub`,
which is how the hub knows it from another, and pass `null` when it signs
out: find its clients in `hub.clients`. The server never asks again whether
such an account's cookie is still good. The site does that, or its member stays in every channel
until the socket closes. The module can't check such an account, so its socket does not resume:
after a drop it joins again. A channel let into without `identify` counts as
a visitor's, and does resume.
