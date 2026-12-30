---
'@druxt-contrib/sockets': minor
---

Live updates for Druxt over a WebSocket. When Drupal purges something, open pages refetch what they show of it. `DruxtSockets` and `v-druxt-sockets` put a channel of any kind on a page, and `DruxtPresence` shows who is there. A site adds kinds of channel through handlers. On the server, `createRooms` opens rooms by code, `createLive` keeps a channel in step with a Drupal resource, and `createDrupal` gives a handler an account of its own.
