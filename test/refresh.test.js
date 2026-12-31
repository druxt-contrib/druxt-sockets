import { affected, shown, shows } from '../src/runtime/refresh'

const resources = {
  'node--recipe': {
    'uuid-1': {
      _default: { data: { attributes: { drupal_internal__nid: 1 } } },
    },
    'uuid-2': { _default: { data: { attributes: {} } } },
  },
  'taxonomy_term--tags': {
    'uuid-t': {
      _default: { data: { attributes: { drupal_internal__tid: 7 } } },
    },
  },
  'block--block': { 'uuid-b': { _default: null } },
  'comment--comment': {
    'uuid-c': {
      _default: { data: { attributes: { drupal_internal__cid: 5 } } },
    },
  },
  'node--page': {
    'uuid-r': {
      _default: {
        data: {
          attributes: { drupal_internal__nid: 40, drupal_internal__vid: 1 },
        },
      },
    },
  },
}

describe('affected', () => {
  test('a change that names nothing is everything', () => {
    const everything = { everything: true, entities: [], lists: false }
    expect(affected({ tags: [], resources: [] }, resources)).toEqual(everything)
    expect(affected(undefined, resources)).toEqual(everything)
  })

  test('names the resources that the store has, whatever they carry', () => {
    const change = {
      tags: ['node:2'],
      resources: [
        ['node--recipe', 'uuid-2'],
        ['node--recipe', 'gone'],
        ['media--image', 'uuid-m'],
      ],
    }
    expect(affected(change, resources)).toEqual({
      everything: false,
      entities: [{ type: 'node--recipe', id: 'uuid-2' }],
      lists: false,
    })
    expect(affected(change, undefined).entities).toEqual([])
  })

  test('a listing that changed is any of them', () => {
    expect(affected({ tags: ['_list'] }, resources)).toEqual({
      everything: false,
      entities: [],
      lists: true,
    })
  })
})

describe('shown', () => {
  test('the content of the store, by type and uuid', () => {
    expect(shown(undefined)).toEqual([])
    expect(
      shown({
        ...resources,
        'menu--menu': {
          m: {
            _default: { data: { attributes: { drupal_internal__id: 'a' } } },
          },
        },
        'node--bare': { b: { _default: { data: {} } }, gone: null },
        'node--none': null,
      })
    ).toEqual([
      ['node--recipe', 'uuid-1'],
      ['node--recipe', 'uuid-2'],
      ['taxonomy_term--tags', 'uuid-t'],
      ['comment--comment', 'uuid-c'],
      ['node--page', 'uuid-r'],
      ['node--bare', 'b'],
    ])
  })
})

describe('shows', () => {
  const vm = (name, props = {}) => ({ $options: { name }, ...props })
  const change = {
    everything: false,
    entities: [{ id: 'u' }],
    lists: true,
  }

  test('an entity shows what names it, unless it is a form', () => {
    expect(shows(vm('DruxtEntity', { uuid: 'u' }), change)).toBe(true)
    expect(
      shows(vm('DruxtEntity', { uuid: 'x', type: 'node--a' }), change)
    ).toBe(false)
    expect(shows(vm('DruxtEntity'), { ...change, everything: true })).toBe(true)
    expect(
      shows(vm('DruxtEntity', { uuid: 'u', schemaType: 'form' }), change)
    ).toBe(false)
  })

  test('views and menus show listings; anything else shows nothing', () => {
    expect(shows(vm('DruxtView'), change)).toBe(true)
    expect(shows(vm('DruxtMenu'), { ...change, lists: false })).toBe(false)
    expect(shows(vm('DruxtMenu'), { lists: false, everything: true })).toBe(
      true
    )
    expect(shows(vm('Other'), change)).toBe(false)
  })
})
