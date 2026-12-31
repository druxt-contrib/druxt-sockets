<!-- vale off -->
<!-- The alt text describes what the banner shows: the @druxt-contrib/sockets mark, name and description. The name-colon-description form trips ColonUsage. -->
<a href="https://druxtjs.org">
  <img src="https://raw.githubusercontent.com/druxt-contrib/druxt-sockets/0.x/.github/banner.svg" alt="@druxt-contrib/sockets: Sockets module for Druxt">
</a>
<!-- vale on -->

# @druxt-contrib/sockets

[![npm](https://img.shields.io/npm/v/@druxt-contrib/sockets)](https://www.npmjs.com/package/@druxt-contrib/sockets)
[![npm@dev](https://img.shields.io/npm/v/@druxt-contrib/sockets/dev)](https://www.npmjs.com/package/@druxt-contrib/sockets/v/dev)
[![Docs](https://img.shields.io/badge/docs-online-blue)](https://contrib.druxtjs.org/druxt-sockets/)
[![CI](https://github.com/druxt-contrib/druxt-sockets/actions/workflows/ci.yml/badge.svg?branch=0.x)](https://github.com/druxt-contrib/druxt-sockets/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/druxt-contrib/druxt-sockets/branch/0.x/graph/badge.svg)](https://codecov.io/gh/druxt-contrib/druxt-sockets)
[![Known Vulnerabilities](https://snyk.io/test/github/druxt-contrib/druxt-sockets/badge.svg?targetFile=package.json)](https://snyk.io/test/github/druxt-contrib/druxt-sockets?targetFile=package.json)
[![Discord](https://img.shields.io/discord/753866667590680587?label=discord&logo=discord&logoColor=white)](https://discord.druxtjs.org)

> Sockets module for Druxt

Live updates for [Druxt](https://druxtjs.org) over a WebSocket. A save in
Drupal reaches every open page within a second. A page knows who else has it
open, and a site can add channels of its own.

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Showing who is here](#showing-who-is-here)
- [A channel of your own](#a-channel-of-your-own)
- [Options](#options)
- [Limits](#limits)
- [Troubleshooting](#troubleshooting)
- [More documentation](#more-documentation)

## Features

- Refetches the entities, views and menus a page shows when they change in
  Drupal, and leaves the rest of the page alone.
- Tells a page of a change only when its reader may read what changed.
- Lists who has a page open, with `DruxtPresence`.
- Themes a channel the way Druxt themes anything else, with `DruxtSockets` and
  a wrapper component.
- Opens rooms by a short code, for people to share a page or a game.
- Reconnects after a dropped connection as the same person.

## How it works

1. The module attaches a WebSocket to the Node server that runs the site.
2. The page joins its own channel and says which resources it shows.
3. Someone saves in Drupal. [Purge](https://www.drupal.org/project/purge) posts
   the cache tags that changed to the site.
4. The server asks Drupal's JSON:API whether each reader may read what changed,
   then tells their page.
5. The page refetches those components from Drupal.

## Requirements

- Nuxt 2 with Druxt 0.22 or later.
- Node 16.20.1 or later, and a site that runs on a Node server. A site of
  static files needs [somewhere else to run the socket](docs/hosting.md#on-another-host).
- For live updates, Drupal with Purge and
  [Generic HTTP Purger](https://www.drupal.org/project/purge_purger_http).
- For the names of signed-in visitors,
  [Simple OAuth](https://www.drupal.org/project/simple_oauth).

## Quick start

1. Install the module:

   ```sh
   npm install @druxt-contrib/sockets
   ```

2. Add it to `nuxt.config.js`, under `modules` and not `buildModules`:

   ```js
   export default {
     modules: ['druxt', '@druxt-contrib/sockets'],
     druxt: {
       baseUrl: 'https://drupal.example.com',
     },
   }
   ```

3. Set up Drupal to post its purges to `https://<site>/_sockets/purge`, as
   [Drupal setup](docs/drupal-setup.md#sending-purges) shows.

4. Build the site, then start it with the secret you gave Drupal:

   ```sh
   npx nuxt build
   DRUXT_SOCKETS_SECRET=... npx nuxt start
   ```

To check it, open an article on the site, then save it in Drupal with a new
title. The page shows the title without a reload.

## Showing who is here

```vue
<DruxtPresence :activity="editing ? 'editing' : ''" />
```

It lists who has the page open. Theme it with a `DruxtPresencePage` component
in `components/druxt/presence/`.

**A `page:` channel lets anyone in.** Whoever knows a path can learn how many
people have it open. Where some pages are not for everyone, close these
channels or check who joins, as [Presence](docs/presence.md) shows.

## A channel of your own

A handler on the server decides what a kind of channel does:

```js
// server/sockets.js
module.exports = () => ({
  room: {
    // For `people`, below.
    presence: true,
    message(hub, channel, client, type, payload) {
      if (type === 'wave') hub.broadcast(channel, 'wave', { from: client.name })
    },
  },
})
```

```js
// nuxt.config.js
sockets: {
  handlers: '~/server/sockets.js',
}
```

A wrapper component shows it on the page.
`components/druxt/sockets/Room.vue`:

```vue
<template>
  <button @click="send('wave', {})">{{ people.length }} here</button>
</template>

<script>
import { DruxtSocketsMixin } from '@druxt-contrib/sockets/mixins'

export default { mixins: [DruxtSocketsMixin] }
</script>
```

```vue
<DruxtSockets channel="room:ABCD" />
```

What arrives in a handler comes from the browser, so check it before you use
it. [Channels](docs/channels.md) covers who may join, the directive and the
`$sockets` client.

## Options

All options are optional, and go under `sockets`. These are the common ones:

| Option           | Default                | Description                                                                                                           |
| ---------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `handlers`       | none                   | A file with the site's own kinds of channel                                                                           |
| `secret`         | `DRUXT_SOCKETS_SECRET` | The secret Drupal sends with a purge                                                                                  |
| `path`           | `/_sockets`            | Where the socket listens                                                                                              |
| `origins`        | any                    | The origins a socket may open from. Set it when a handler reads a cookie                                              |
| `resumeOnReload` | `false`                | A page that loads again goes on as the same person. Read [the rules](docs/channels.md#connections-and-sign-ins) first |

[Options](docs/options.md) lists them all.

## Limits

- State lives in one Node process. The module has no shared broker for a site
  that runs several.
- A restart ends every room.
- Only a purge is told. A page whose cache runs out with time shows the change
  when it is next opened.

## Troubleshooting

These are the commonest problems. [Troubleshooting](docs/troubleshooting.md)
covers the rest.

- **The socket never opens.** Check that the module is under `modules`, and
  that a proxy in front [passes WebSockets on](docs/hosting.md#behind-a-proxy).
- **Drupal's purge gets a 403.** The secret in Drupal isn't the one the site
  started with.
- **A page doesn't change after a save.** Check that its reader may read the
  entity from JSON:API.

## More documentation

These pages are also published as a [documentation site](https://contrib.druxtjs.org/druxt-sockets/).

- [Drupal setup](docs/drupal-setup.md): purges, roles and an account for the
  server
- [Live updates](docs/live-updates.md): who hears of a change, and data a page
  fetches itself
- [Presence](docs/presence.md)
- [Channels](docs/channels.md): the component, the directive, handlers and the
  client
- [Rooms and live resources](docs/rooms-and-live-resources.md)
- [Hosting](docs/hosting.md): proxies, your own server and limits
- [Options](docs/options.md)
- [Troubleshooting](docs/troubleshooting.md)
- [The example](https://github.com/druxt-contrib/druxt-sockets/tree/0.x/example),
  a Nuxt site and a Drupal site
- [Contributing](CONTRIBUTING.md)

## Licence

[MIT](LICENSE).
