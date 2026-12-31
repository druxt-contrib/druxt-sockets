/* eslint-disable vue/one-component-per-file */
import { createLocalVue, mount } from '@vue/test-utils'
import DruxtSockets from '../../src/components/DruxtSockets.vue'
import { DruxtSocketsMixin } from '../../src/runtime/mixins'
import { fakeSockets, mountModule } from './helpers'

const { createHub } = require('../../src/server/hub')

const tick = async (wrapper) => {
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
}

describe('DruxtSockets', () => {
  test("subscribes to the route's page as a reader by default", async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, { mocks: { $sockets } })
    expect($sockets.subscribe).toHaveBeenCalledWith(
      'page:/en/recipes',
      expect.any(Function),
      { activity: '' }
    )
    expect(wrapper.vm.kind).toBe('page')
    expect(wrapper.vm.channelKey).toBe('/en/recipes')
    wrapper.destroy()
    expect($sockets.subs).toHaveLength(0)
  })

  test.each([
    ['/~/notes', 'page:/%7E/notes'],
    ['/café/(1)', 'page:/caf%C3%A9/%281%29'],
    ['/caf%C3%A9', 'page:/caf%C3%A9'],
    [
      `/${'レシピ'.repeat(8)}`,
      `page:/${encodeURIComponent('レシピ').repeat(8)}`,
    ],
  ])('the page %s has a channel the server takes', async (path, channel) => {
    const $sockets = fakeSockets()
    await mountModule(DruxtSockets, {
      mocks: { $sockets, $route: { path, meta: {} } },
    })
    expect($sockets.subs[0].channel).toBe(channel)
    const send = jest.fn()
    const hub = createHub()
    hub.receive(hub.connect(send), JSON.stringify({ type: 'join', channel }))
    expect(hub.members(channel)).toHaveLength(1)
  })

  test('sends a payload with its join, and joins again when it changes', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'room:A', payload: { secret: 's' } },
      mocks: { $sockets },
    })
    const sent = () => $sockets.subs.map(({ options }) => options)
    expect(sent()).toEqual([{ secret: 's', activity: '' }])
    await wrapper.setProps({ payload: { secret: 's' } })
    expect($sockets.subscribe).toHaveBeenCalledTimes(1)
    await wrapper.setProps({ payload: { secret: 't' } })
    expect(sent()).toEqual([{ secret: 't', activity: '' }])
    // The theme is not given it: a secret stays out of the markup.
    expect(wrapper.vm.sockets).not.toHaveProperty('payload')
  })

  test('keeps the latest payload of each type, and who is there', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'game:A' },
      mocks: { $sockets },
    })
    $sockets.deliver({ type: 'game', channel: 'game:A', payload: { turn: 1 } })
    $sockets.deliver({ type: 'game', channel: 'game:A', payload: { turn: 2 } })
    $sockets.deliver({ type: 'error', channel: 'game:A', payload: { m: 1 } })
    $sockets.deliver({
      type: 'presence',
      channel: 'game:A',
      payload: { people: [{ id: 'me' }, { id: 'ed' }] },
    })
    expect(wrapper.vm.messages.game).toEqual({ turn: 2 })
    expect(wrapper.vm.messages.error).toEqual({ m: 1 })
    expect(wrapper.vm.people.map((p) => p.id)).toEqual(['me', 'ed'])
  })

  test('forgets what it heard when the visitor is someone else', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'game:A' },
      mocks: { $sockets },
    })
    $sockets.deliver({
      type: 'presence',
      channel: 'game:A',
      payload: { people: [{ id: 'ed', name: 'Ed' }] },
    })
    expect(wrapper.vm.people).toHaveLength(1)
    $sockets.state.id = 'other'
    await wrapper.vm.$nextTick()
    expect(wrapper.vm.people).toEqual([])
    expect(wrapper.vm.messages).toEqual({})
  })

  test('send is bound to its channel', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'game:A' },
      mocks: { $sockets },
    })
    wrapper.vm.sockets.send('move', { x: 1 })
    expect($sockets.send).toHaveBeenCalledWith('move', 'game:A', { x: 1 })
  })

  test('follows its channel and activity', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'game:A' },
      mocks: { $sockets },
    })
    $sockets.deliver({ type: 'game', channel: 'game:A', payload: {} })
    await wrapper.setProps({ channel: 'game:B' })
    expect($sockets.subs.map((s) => s.channel)).toEqual(['game:B'])
    expect(wrapper.vm.messages).toEqual({})
    expect(wrapper.vm.people).toEqual([])

    await wrapper.setProps({ activity: 'editing' })
    expect($sockets.subs).toHaveLength(1)
    expect($sockets.subs[0].options).toEqual({ activity: 'editing' })
  })

  test('before the socket, or on the server, it is empty', async () => {
    const wrapper = await mountModule(DruxtSockets)
    expect(wrapper.vm.sockets).toMatchObject({
      channel: 'page:/en/recipes',
      connected: false,
      self: null,
      people: [],
      messages: {},
    })
    wrapper.vm.sockets.send('move', {})
    wrapper.destroy()
  })

  test("a site's theme for the kind gets the channel's data, and follows it", async () => {
    const localVue = createLocalVue()
    localVue.component('DruxtSocketsGame', {
      mixins: [DruxtSocketsMixin],
      render(h) {
        return h(
          'p',
          { class: 'themed' },
          `${this.channel}/${this.kind}/${this.channelKey}/${this.activity}/${this.self}/${
            this.connected
          }/${this.people.length}/${(this.messages.game || {}).turn}`
        )
      },
    })
    const $sockets = fakeSockets()
    const wrapper = await mountModule(
      DruxtSockets,
      { propsData: { channel: 'game:A' }, mocks: { $sockets } },
      localVue
    )
    expect(wrapper.vm.component.is).toBe('DruxtSocketsGame')
    expect(wrapper.find('.themed').text()).toBe(
      'game:A/game/A//me/true/0/undefined'
    )
    $sockets.deliver({ type: 'game', channel: 'game:A', payload: { turn: 3 } })
    await tick(wrapper)
    expect(wrapper.find('.themed').text()).toBe('game:A/game/A//me/true/0/3')
  })

  test('another kind of channel gets the theme of its own', async () => {
    const localVue = createLocalVue()
    for (const kind of ['Game', 'Room'])
      localVue.component(`DruxtSockets${kind}`, {
        mixins: [DruxtSocketsMixin],
        render(h) {
          return h('p', { class: kind }, this.channel)
        },
      })
    const wrapper = await mountModule(
      DruxtSockets,
      { propsData: { channel: 'game:A' }, mocks: { $sockets: fakeSockets() } },
      localVue
    )
    await wrapper.setProps({ channel: 'room:B' })
    await tick(wrapper)
    await tick(wrapper)
    expect(wrapper.find('.Game').exists()).toBe(false)
    expect(wrapper.find('.Room').text()).toBe('room:B')
  })

  test('falls back to the default theme', async () => {
    const localVue = createLocalVue()
    localVue.component('DruxtSocketsDefault', {
      props: { channel: { type: String, default: '' } },
      render(h) {
        return h('p', { class: 'fallback' }, this.channel)
      },
    })
    const wrapper = await mountModule(
      DruxtSockets,
      { propsData: { channel: 'room:AB' }, mocks: { $sockets: fakeSockets() } },
      localVue
    )
    expect(wrapper.vm.component.is).toBe('DruxtSocketsDefault')
    expect(wrapper.find('.fallback').text()).toBe('room:AB')
    // Undeclared channel data is not written onto the theme's root.
    const attrs = wrapper.find('.fallback').attributes()
    for (const key of ['activity', 'people', 'messages', 'send', 'kind'])
      expect(attrs).not.toHaveProperty(key)
  })

  test('a default slot receives the channel data', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtSockets, {
      propsData: { channel: 'game:A' },
      mocks: { $sockets },
      scopedSlots: {
        default:
          '<p class="slot">{{ props.kind }}/{{ props.people.length }}</p>',
      },
    })
    $sockets.deliver({
      type: 'presence',
      channel: 'game:A',
      payload: { people: [{ id: 'me' }] },
    })
    await tick(wrapper)
    expect(wrapper.find('.slot').text()).toBe('game/1')
  })

  test('an attribute the site sets is kept', async () => {
    const localVue = createLocalVue()
    localVue.component('DruxtSocketsDefault', {
      render(h) {
        return h('p', { class: 'fallback' })
      },
    })
    const wrapper = await mountModule(
      DruxtSockets,
      { attrs: { kind: 'set' }, mocks: { $sockets: fakeSockets() } },
      localVue
    )
    expect(wrapper.find('.fallback').attributes('kind')).toBe('set')
  })

  test('a debug component is left alone when the data changes', async () => {
    const wrapper = await mountModule(DruxtSockets, {
      mocks: { $sockets: fakeSockets() },
    })
    wrapper.vm.component = { is: 'DruxtDebug', props: { summary: 'x' } }
    wrapper.vm.refreshProps()
    expect(wrapper.vm.component.props).toEqual({ summary: 'x' })
    wrapper.vm.component = null
    wrapper.vm.refreshProps()
    expect(wrapper.vm.component).toBe(null)
    wrapper.destroy()
  })
})

describe('DruxtSockets, across a server render', () => {
  const theme = () => {
    const localVue = createLocalVue()
    localVue.component('DruxtSocketsDefault', {
      mixins: [DruxtSocketsMixin],
      render: (h) => h('p'),
    })
    return localVue
  }

  test('stores no function in what the server writes into the page', async () => {
    const wrapper = await mountModule(DruxtSockets, {}, theme())
    const { props, propsData } = wrapper.vm.component
    expect(props).toHaveProperty('send', undefined)
    expect(propsData).not.toHaveProperty('send')
  })

  test('hydrated, the theme gets the live send', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(
      DruxtSockets,
      { mocks: { $sockets } },
      theme()
    )
    const { component } = wrapper.vm
    wrapper.vm.component = {
      ...component,
      props: { ...component.props, send: undefined },
    }
    for (const hook of wrapper.vm.$options.mounted) hook.call(wrapper.vm)
    wrapper.vm.component.props.send('move', {})
    expect($sockets.send).toHaveBeenCalledWith('move', 'page:/en/recipes', {})
  })
})

describe('DruxtSocketsMixin', () => {
  test('defaults to an empty channel', () => {
    const wrapper = mount(
      {
        mixins: [DruxtSocketsMixin],
        render: (h) => h('p'),
      },
      { propsData: { channel: 'game:A' } }
    )
    expect(wrapper.props()).toMatchObject({
      activity: '',
      connected: false,
      people: [],
      messages: {},
    })
    expect(wrapper.vm.send('move')).toBe(undefined)
  })
})
