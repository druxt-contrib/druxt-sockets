import Vue from 'vue'
import { createSockets } from '<%= options.client %>'

const options = <%= JSON.stringify(options) %>

export default (context, inject) => {
  const sockets = createSockets(context, { ...options, Vue })
  inject('sockets', sockets)
  // After the app is mounted: what the socket sets is not in the hydration.
  sockets.ready.then(sockets.connect)
}
