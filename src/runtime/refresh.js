/**
 * What a change means for an open page: which entities in the Druxt store it
 * names, and whether any listing changed. Plain functions, so the mapping is
 * testable without a browser.
 */

/** What the server says for any listing, view or menu that changed. */
const LIST = '_list'

/** JSON:API's prefix for an entity's internal ids, whatever its type. */
const INTERNAL = 'drupal_internal__'

/** Whether an internal id is a config entity's: a word, not a number. */
const isConfig = (attributes) =>
  Object.keys(attributes).some(
    (key) =>
      key.startsWith(INTERNAL) && !/^\d*$/.test(String(attributes[key] || ''))
  )

/**
 * The store's resources as `[type, uuid]`, for the server to say when they
 * change. A config entity's purges refresh nothing by id, so none of them.
 */
export function shown(resources) {
  const all = []
  for (const [type, byId] of Object.entries(resources || {})) {
    for (const [uuid, byPrefix] of Object.entries(byId || {})) {
      const docs = Object.values(byPrefix || {}).filter((d) => (d || {}).data)
      if (docs.length && !docs.some((d) => isConfig(d.data.attributes || {})))
        all.push([type, uuid])
    }
  }
  return all
}

/**
 * What a `content:changed` means for the store: which of its resources, as
 * `{ type, id }`, and whether a listing changed. One that names nothing is
 * everything.
 */
export function affected({ tags = [], resources = [] } = {}, stored) {
  return {
    everything: !tags.length && !resources.length,
    entities: resources
      .filter(([type, id]) => ((stored || {})[type] || {})[id])
      .map(([type, id]) => ({ type, id })),
    lists: tags.includes(LIST),
  }
}

/** Whether a component shows something the purge changed. */
export function shows(vm, change) {
  const name = vm.$options.name
  if (name === 'DruxtEntity') {
    // An open form keeps what the editor is typing.
    if ((vm.schemaType || 'view') === 'form') return false
    return change.everything || change.entities.some((e) => e.id === vm.uuid)
  }
  if (name === 'DruxtView' || name === 'DruxtMenu') {
    return change.everything || change.lists
  }
  return false
}
