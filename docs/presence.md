# Presence

`DruxtPresence` is a `DruxtSockets` that passes on who is there and nothing
else: `channel`, `activity`, `self` and `people`. `DruxtPresenceMixin` declares
them.

```vue
<DruxtPresence :activity="editing ? 'editing' : ''" />
```

Its theme component is `DruxtPresencePage` for a `page:` channel, else
`DruxtPresenceDefault`, from `components/druxt/presence/`. Without one, it
lists the names of who is here in a live status region.

The server announces presence on `page:` channels, and on a kind of your own
whose handler sets `presence: true`.

**A `page:` channel lets anyone in.** Whoever knows a path can join its channel
and learn how many people have it open and what they do there, and any signed-in
account sees their names. Nobody is on a page's channel until the site puts
`DruxtPresence` or a `DruxtSockets` without a `channel` on that page, or joins
it in another way. Where some pages are not for everyone, check the
join, or close these channels:

```js
// server/sockets.js
module.exports = () => ({
  page: { authorize: () => false },
})
```

## Who is who

The module classifies nobody and names nobody. Each person in `people` is
`{ id, name, signedIn, roles, activity }`. An account with the page open in two
tabs is one person, whose `id` is this visitor's own in each.

- `name` is Drupal's for a signed-in visitor, `preferred_username` then
  `name`, and `null` for anyone else, unless the site's `name(user, client)`
  option says otherwise. It runs on connect and again on each sign-in check,
  so derive a guest's name from `client.id` to keep it the same.
- `roles` are the Drupal roles from the userinfo claim `rolesClaim` names,
  `roles` by default. [Drupal setup](drupal-setup.md#roles-in-the-sign-in) adds
  it.
- `activity` is what the page says the visitor is doing, such as `editing`:
  a short word, and a hint for display, never a permission. Drupal decides
  who may save.

Presence reaches each viewer through `describe(person, viewer)`. By default
an anonymous viewer sees no signed-in person's name and no roles, and a
signed-in viewer sees everything. A site's own `describe` returns what a
viewer may see of a person, or `null` to leave them out.

Handlers get the client's `user`, the userinfo, and its `roles`, to check
access by the site's own roles.
