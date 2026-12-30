/**
 * The example's channel kinds: `echo:`, where whatever one member sends,
 * every member hears, and every member knows who else is there.
 */
module.exports = () => ({
  echo: {
    presence: true,
    message(hub, channel, client, type, payload) {
      hub.broadcast(channel, type, payload)
    },
  },
})
