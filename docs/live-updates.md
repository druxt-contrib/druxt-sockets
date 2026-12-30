# Live updates

When Drupal purges, each open page hears which of the things it shows
changed. The browser flushes those entities from the Druxt store and refetches
the `DruxtEntity`, `DruxtView` and `DruxtMenu` components that show them. An
entity form that is open keeps what the editor is typing.

[Drupal setup](drupal-setup.md) covers the purge itself.

- [Who hears of a change](#who-hears-of-a-change)
- [Tags that aren't an entity's own](#tags-that-arent-an-entitys-own)
- [Data the page fetches itself](#data-the-page-fetches-itself)
- [Holding an entity back](#holding-an-entity-back)
- [Another sign-in](#another-sign-in)

## Who hears of a change

A cache tag such as `node:23` says that there is a node 23 and that it has
changed, so a page hears it only when its reader may read that node. The
page tells the server which resources it holds, by type and UUID, and the
server reads each from Drupal's JSON:API, with the reader's own token or as
a visitor. It hears the tags of those Drupal answered with, and no others.
Each check is for one purge: the page fetches again, and is checked again.

- Visitors share an answer until a purge names it, or for a minute. A site
  with no sign-in has nothing to set up. A signed-in page costs a request to
  Drupal for each resource it holds.
- Without `drupalUrl` no page hears an entity's tag.
- Every page hears `_list` when any listing, view or menu may have changed,
  and fetches its own again. That says nothing of what changed, but it does
  say when. To keep that from pages too, make `ignore` match those tags;
  a listing then shows a change when it is next opened.
- No page hears any other tag, such as `config:block.block.x`.

## Tags that aren't an entity's own

The server knows an entity's tag from its internal id: `node:23`. Two kinds
of resource need to be told of, with `tags`: a tag, or the start of one, and
the resource types it changes.

```js
sockets: {
  tags: {
    // A computed field with a tag of its own.
    'shop:stock': ['node--product'],
    // Types that JSON:API has under another name, as Commerce API's are.
    commerce_order: ['order--default'],
    commerce_product: ['product--physical', 'product--media'],
  },
}
```

`shop:stock` stands for `shop:stock:7` as well. A page fetches those it shows
of these types again, each as its own reader, and never hears the tag.

## Data the page fetches itself

The module refetches `DruxtEntity`, `DruxtView` and `DruxtMenu`. A page that
gets its data in a `fetch()` of its own listens for the change. By then the
store is flushed, so `druxt/getCollection` asks Drupal again:

```js
mounted() {
  this.off = this.$sockets.on('content:changed', ({ payload }) => {
    // `resources` has what changed, as `[type, uuid]`. Both empty is everything.
    const { resources, tags } = payload
    const mine = resources.some(([type]) => type === 'node--article')
    if (mine || tags.includes('_list') || !resources.length) this.$fetch()
  })
},
beforeDestroy() {
  this.off()
},
```

With no Drupal to purge, as on a recorded one, `current().contentChanged(tags)`
from `@druxt-contrib/sockets/server` does what a purge does.

## Holding an entity back

A site can stop an entity from refetching, such as while it holds an
unsaved draft:

```js
// plugins/drafts.client.js
export default ({ $sockets, store }) => {
  $sockets.hold((type, uuid) => !!store.state.drafts[`${type}:${uuid}`])
}
```

`hold` returns a function that ends it.

## Another sign-in

Set `readTag` where Drupal can't be asked like that, as on a site that signs
in with a session cookie, or whose JSON:API has other paths or names. It is
called with `{ type, id }` and `{ token, user, client }`. It returns the
resource's cache tag when this reader may read it, `true` when it has none to
go by, or `null`. Node has a `fetch` of its own from version 18; on Node 16,
import one:

```js
sockets: {
  // Drupal is asked with the reader's own cookie.
  readTag: async ({ type, id }, { client }) => {
    const [entity, bundle] = type.split('--')
    const url = `https://drupal.example.com/jsonapi/${entity}/${bundle}/${id}`
    const { cookie = '' } = client.request.headers
    const answer = await fetch(url, { headers: { cookie } })
    if (!answer.ok) return null
    const { attributes } = (await answer.json()).data
    const key = { node: 'drupal_internal__nid' }[entity]
    return key ? `${entity}:${attributes[key]}` : true
  },
}
```
