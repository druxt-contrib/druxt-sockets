/**
 * Live resources: a channel follows something in Drupal by its cache tags.
 * When a purge names one of them, the hub reads the thing again and sends
 * it to the channel, so a room shows an order, a stock level or a page as
 * Drupal has it now, without the browser asking.
 */

/** A tag matcher from a pattern: a RegExp, a list of tags, or a function. */
const matcher = (tags) => {
  // Not `test`, which goes on from its last match with a `g`.
  if (tags instanceof RegExp) return (tag) => tag.search(tags) >= 0
  if (Array.isArray(tags)) return (tag) => tags.includes(tag)
  if (typeof tags === 'function') return tags
  throw new TypeError('follow needs tags: a RegExp, a list or a function')
}

/**
 * `follow(channel, { tags, read, type })` makes a channel follow what `read`
 * returns, re-read and broadcast as `type` (`resource`) whenever a purged tag
 * matches `tags`. `onTags(hub, tags)` is the handler hook that does it, and
 * `handler(hooks)` wraps a handler with it, dropping a following when its
 * channel empties. `push(hub, channel)` reads and sends now, for a join.
 * Reads of one channel do not overlap: a purge during a read reads again
 * after it, once.
 */
function createLive({ log = () => {} } = {}) {
  const followed = new Map()

  const follow = (channel, { tags, read, type = 'resource' } = {}) => {
    if (typeof read !== 'function')
      throw new TypeError('follow needs read: () => payload')
    followed.set(channel, {
      matches: matcher(tags),
      read,
      type,
      reading: null,
      again: false,
    })
  }

  const unfollow = (channel) => followed.delete(channel)

  /** Read a following and send what came back, coalescing overlapping reads. */
  const push = (hub, channel) => {
    const entry = followed.get(channel)
    if (!entry) return Promise.resolve()
    if (entry.reading) {
      entry.again = true
      return entry.reading
    }
    // The read starts now; a throw from it rejects like a rejection does.
    entry.reading = new Promise((resolve) => resolve(entry.read()))
      .then(
        (payload) => {
          // Unfollowed meanwhile, or nothing to say: nothing is sent.
          if (followed.get(channel) === entry && payload !== undefined)
            hub.broadcast(channel, entry.type, payload)
        },
        (e) => log(`live ${channel} not read: ${(e && e.message) || e}`)
      )
      .catch((e) => log(`live ${channel} not sent: ${(e && e.message) || e}`))
      .then(() => {
        entry.reading = null
        if (!entry.again) return
        entry.again = false
        return push(hub, channel)
      })
    return entry.reading
  }

  const onTags = (hub, tags = []) => {
    const reads = []
    for (const [channel, entry] of followed) {
      // No tags is everything.
      if (!tags.length || tags.some(entry.matches))
        reads.push(push(hub, channel))
    }
    return Promise.all(reads)
  }

  const handler = ({ leave, ...rest } = {}) => ({
    ...rest,
    onTags(hub, tags) {
      // A throw rejects like a rejection does, and the reads still start.
      const own = new Promise((resolve) =>
        resolve(rest.onTags && rest.onTags(hub, tags))
      )
      return Promise.all([own, onTags(hub, tags)])
    },
    // With whatever else the hook is given, such as a room.
    leave(hub, channel, ...rest) {
      if (!hub.members(channel).length) unfollow(channel)
      if (leave) return leave(hub, channel, ...rest)
    },
  })

  return {
    follow,
    unfollow,
    following: (channel) => followed.has(channel),
    push,
    onTags,
    handler,
  }
}

module.exports = { createLive, matcher }
