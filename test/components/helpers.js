import Vue from 'vue'
import { createLocalVue, mount } from '@vue/test-utils'

/** A `$sockets` stand-in: records subscriptions and sends, delivers messages. */
export const fakeSockets = () => {
  const subs = []
  return {
    state: Vue.observable({ id: 'me', connected: true }),
    send: jest.fn(),
    subscribe: jest.fn((channel, fn, options) => {
      const sub = { channel, fn, options }
      subs.push(sub)
      return () => subs.splice(subs.indexOf(sub), 1)
    }),
    deliver(message) {
      subs
        .filter((s) => s.channel === message.channel)
        .forEach((s) => s.fn(message))
    },
    subs,
  }
}

/** Mount, then run the module's fetch as Nuxt would. */
export const mountModule = async (
  component,
  options = {},
  localVue = createLocalVue()
) => {
  const wrapper = mount(component, {
    localVue,
    ...options,
    mocks: {
      $fetchState: { pending: false },
      $nuxt: { context: { isDev: false } },
      $route: { path: '/en/recipes', meta: {} },
      ...options.mocks,
    },
  })
  await wrapper.vm.$options.fetch.call(wrapper.vm)
  await wrapper.vm.$nextTick()
  return wrapper
}
