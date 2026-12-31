/** What a member may say. Any other type is dropped, not passed on. */
const TYPES = ['shout', 'submit']

/**
 * The example's channel kinds: `echo:`, where every member hears what one
 * member sends, and knows who else is there.
 */
module.exports = () => ({
  echo: {
    presence: true,
    message(hub, channel, client, type, payload) {
      if (TYPES.includes(type)) hub.broadcast(channel, type, payload)
    },
  },
})
