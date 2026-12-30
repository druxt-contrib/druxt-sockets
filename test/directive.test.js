/* eslint-disable vue/one-component-per-file */
import { createLocalVue, mount } from '@vue/test-utils'
import { directive } from '../src/runtime/directive'
import { fakeSockets } from './components/helpers'

const mountWith = (template, { $sockets, data = {}, methods = {} } = {}) => {
  const localVue = createLocalVue()
  localVue.directive('druxt-sockets', directive)
  return mount(
    { template, data: () => data, methods },
    { localVue, mocks: { $sockets }, attachTo: document.body }
  )
}

describe('v-druxt-sockets', () => {
  test("dispatches each of the channel's messages as a DOM event", async () => {
    const $sockets = fakeSockets()
    const onGame = jest.fn()
    const onError = jest.fn()
    const wrapper = mountWith(
      `<section v-druxt-sockets="'game:A'" @druxt-sockets:game="onGame" @druxt-sockets:error="onError" />`,
      { $sockets, methods: { onGame, onError } }
    )
    expect($sockets.subscribe).toHaveBeenCalledWith(
      'game:A',
      expect.any(Function),
      { activity: '' }
    )
    $sockets.deliver({ type: 'game', channel: 'game:A', payload: { turn: 2 } })
    $sockets.deliver({ type: 'error', channel: 'game:A', payload: { m: 1 } })
    expect(onGame).toHaveBeenCalledTimes(1)
    expect(onGame.mock.calls[0][0].detail).toEqual({ turn: 2 })
    expect(onError.mock.calls[0][0].detail).toEqual({ m: 1 })

    wrapper.destroy()
    expect($sockets.subs).toHaveLength(0)
  })

  test('reflects the connection on the element', async () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(`<section v-druxt-sockets="'game:A'" />`, {
      $sockets,
    })
    expect(wrapper.attributes('data-druxt-sockets-connected')).toBe('')
    $sockets.state.connected = false
    await wrapper.vm.$nextTick()
    expect(wrapper.attributes()).not.toHaveProperty(
      'data-druxt-sockets-connected'
    )
  })

  test('an element with no channel any more is not connected', async () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(`<section v-druxt-sockets="channel" />`, {
      $sockets,
      data: { channel: 'game:A' },
    })
    expect(wrapper.attributes('data-druxt-sockets-connected')).toBe('')
    await wrapper.setData({ channel: '' })
    expect(wrapper.attributes()).not.toHaveProperty(
      'data-druxt-sockets-connected'
    )
  })

  test('an activity, from its modifier', () => {
    const $sockets = fakeSockets()
    mountWith(`<section v-druxt-sockets.editing="'page:/en'" />`, { $sockets })
    expect($sockets.subs[0].options).toEqual({ activity: 'editing' })
  })

  test('follows a change of channel', async () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(
      `<section v-druxt-sockets="channel" :title="title" />`,
      { $sockets, data: { channel: 'game:A', title: 'a' } }
    )
    // A render that leaves the channel alone keeps the subscription.
    wrapper.vm.title = 'b'
    await wrapper.vm.$nextTick()
    expect($sockets.subscribe).toHaveBeenCalledTimes(1)
    wrapper.vm.channel = 'game:B'
    await wrapper.vm.$nextTick()
    expect($sockets.subs.map((s) => s.channel)).toEqual(['game:B'])
    wrapper.vm.channel = ''
    await wrapper.vm.$nextTick()
    expect($sockets.subs).toHaveLength(0)
  })

  test('sends a form on submit, without leaving the page', () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(
      `<form v-druxt-sockets:send.submit="'game:A'"><input name="answer" value="42"></form>`,
      { $sockets }
    )
    const event = new Event('submit', { cancelable: true })
    wrapper.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect($sockets.send).toHaveBeenCalledWith('submit', 'game:A', {
      answer: '42',
    })
  })

  test('sends every value of a field that has several', () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(
      `<form v-druxt-sockets:send.submit="'game:A'">
        <input type="checkbox" name="tag" value="first" checked>
        <input type="checkbox" name="tag" value="second" checked>
        <input type="checkbox" name="tag" value="third" checked>
        <input name="answer" value="42">
        <input name="__proto__" value="x">
      </form>`,
      { $sockets }
    )
    wrapper.element.dispatchEvent(new Event('submit', { cancelable: true }))
    const [, , payload] = $sockets.send.mock.calls[0]
    expect(payload.tag).toEqual(['first', 'second', 'third'])
    expect(payload.answer).toBe('42')
    expect(Object.keys(payload)).toEqual(['tag', 'answer', '__proto__'])
  })

  test('a detail that is not an object goes in one', () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(`<div v-druxt-sockets:send.pick="'game:A'" />`, {
      $sockets,
    })
    const pick = (detail) =>
      wrapper.element.dispatchEvent(new CustomEvent('pick', { detail }))
    ;[3, 0, 'red', false, ['a', 'b']].forEach(pick)
    expect($sockets.send.mock.calls.map(([, , payload]) => payload)).toEqual([
      { detail: 3 },
      { detail: 0 },
      { detail: 'red' },
      { detail: false },
      { detail: ['a', 'b'] },
    ])
  })

  test("sends another event's detail", () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(`<div v-druxt-sockets:send.pick="'game:A'" />`, {
      $sockets,
    })
    wrapper.element.dispatchEvent(
      new CustomEvent('pick', { detail: { card: 3 } })
    )
    wrapper.element.dispatchEvent(new Event('pick'))
    expect($sockets.send.mock.calls).toEqual([
      ['pick', 'game:A', { card: 3 }],
      ['pick', 'game:A', {}],
    ])
    expect($sockets.subscribe).not.toHaveBeenCalled()
    wrapper.destroy()
    wrapper.element.dispatchEvent(new Event('pick'))
    expect($sockets.send).toHaveBeenCalledTimes(2)
  })

  test('receives and sends on one element', () => {
    const $sockets = fakeSockets()
    const wrapper = mountWith(
      `<div v-druxt-sockets="'game:A'" v-druxt-sockets:send.pick="'game:A'" />`,
      { $sockets }
    )
    wrapper.element.dispatchEvent(new Event('pick'))
    expect($sockets.subs).toHaveLength(1)
    expect($sockets.send).toHaveBeenCalledTimes(1)
  })

  test('without sockets, as on the server, it does nothing', () => {
    const wrapper = mountWith(
      `<form v-druxt-sockets="'game:A'" v-druxt-sockets:send.submit="'game:A'" />`
    )
    const event = new Event('submit', { cancelable: true })
    wrapper.element.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    wrapper.destroy()
  })
})
