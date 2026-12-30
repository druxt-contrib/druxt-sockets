/* eslint-disable vue/one-component-per-file */
import { createLocalVue, mount } from '@vue/test-utils'
import DruxtPresence from '../../src/components/DruxtPresence.vue'
import DruxtSockets from '../../src/components/DruxtSockets.vue'
import { DruxtPresenceMixin } from '../../src/runtime/mixins'
import { fakeSockets, mountModule } from './helpers'

const people = (...list) =>
  list.map(([id, name = id, activity = '']) => ({
    id,
    name,
    signedIn: !!name,
    roles: [],
    activity,
  }))

const presence = (channel, ...list) => ({
  type: 'presence',
  channel,
  payload: { people: people(...list) },
})

const tick = async (wrapper) => {
  await wrapper.vm.$nextTick()
  await wrapper.vm.$nextTick()
}

describe('DruxtPresence', () => {
  test('is a DruxtSockets, on the route page by default', async () => {
    expect(DruxtPresence.extends).toBe(DruxtSockets)
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtPresence, { mocks: { $sockets } })
    expect($sockets.subscribe).toHaveBeenCalledWith(
      'page:/en/recipes',
      expect.any(Function),
      { activity: '' }
    )
    wrapper.destroy()
    expect($sockets.subs).toHaveLength(0)
  })

  test('lists who is here by name, in a live status region', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtPresence, { mocks: { $sockets } })
    const region = wrapper.find('.druxt-presence')
    expect(region.attributes()).toMatchObject({
      role: 'status',
      'aria-live': 'polite',
    })
    expect(region.find('ul').exists()).toBe(false)

    $sockets.deliver(
      presence(
        'page:/en/recipes',
        ['ana'],
        ['ben', 'ben', 'editing'],
        ['x', null]
      )
    )
    await tick(wrapper)
    // Nobody is named by the module: an unnamed person is not listed.
    expect(
      wrapper.findAll('.druxt-presence li').wrappers.map((li) => li.text())
    ).toEqual(['ana', 'ben'])
  })

  test('hands on who is here, and nothing else of the channel', async () => {
    const $sockets = fakeSockets()
    const wrapper = await mountModule(DruxtPresence, {
      propsData: { channel: 'game:A', activity: 'editing' },
      mocks: { $sockets },
    })
    $sockets.deliver(presence('game:A', ['me'], ['ed', 'ed', 'editing']))
    expect(wrapper.vm.presence).toEqual({
      channel: 'game:A',
      activity: 'editing',
      self: 'me',
      people: people(['me'], ['ed', 'ed', 'editing']),
    })
  })

  test("a site's theme for the kind gets the presence, and follows it", async () => {
    const localVue = createLocalVue()
    localVue.component('DruxtPresencePage', {
      mixins: [DruxtPresenceMixin],
      render(h) {
        return h(
          'p',
          { class: 'themed' },
          `${this.people.length}/${this.self}/${this.channel}/${this.activity}`
        )
      },
    })
    const $sockets = fakeSockets()
    const wrapper = await mountModule(
      DruxtPresence,
      { mocks: { $sockets } },
      localVue
    )
    expect(wrapper.vm.component.is).toBe('DruxtPresencePage')
    expect(wrapper.find('.themed').text()).toBe('0/me/page:/en/recipes/')
    $sockets.deliver(presence('page:/en/recipes', ['me'], ['ed']))
    await tick(wrapper)
    expect(wrapper.find('.themed').text()).toBe('2/me/page:/en/recipes/')
    // No presence data on the theme's root.
    expect(wrapper.find('.themed').attributes()).toEqual({ class: 'themed' })
  })

  test('falls back to the default theme for any other kind', async () => {
    const localVue = createLocalVue()
    localVue.component('DruxtPresenceDefault', {
      props: { channel: { type: String, default: '' } },
      render(h) {
        return h('p', { class: 'fallback' }, this.channel)
      },
    })
    const wrapper = await mountModule(
      DruxtPresence,
      { propsData: { channel: 'room:AB' }, mocks: { $sockets: fakeSockets() } },
      localVue
    )
    expect(wrapper.vm.component.is).toBe('DruxtPresenceDefault')
    expect(wrapper.find('.fallback').attributes()).toEqual({
      class: 'fallback',
    })
  })
})

describe('DruxtPresenceMixin', () => {
  test('defaults to nobody', () => {
    const wrapper = mount(
      { mixins: [DruxtPresenceMixin], render: (h) => h('p') },
      { propsData: { channel: 'page:/' } }
    )
    expect(wrapper.props()).toMatchObject({
      activity: '',
      self: null,
      people: [],
    })
  })
})
