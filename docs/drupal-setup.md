# Drupal setup

Drupal has to send the site what it purges, for live updates. It also needs
Simple OAuth where the site shows names and roles. A channel of your own works
without either.

- [Sending purges](#sending-purges)
- [Roles in the sign-in](#roles-in-the-sign-in)
- [Checking a role](#checking-a-role)
- [An account for the server](#an-account-for-the-server)

## Sending purges

1. Enable Purge, Purge Tokens, Purge Queuer Core Tags, Purge Processor Late
   Runtime and Generic HTTP Purger.
2. Add an HTTP Bundled Purger for tag invalidations, posting to
   `https://<site>/_sockets/purge`.
3. Give it a header `X-Druxt-Sockets-Secret` with the secret, and the body
   `[invalidations:separated_comma]`, as `text/plain`.
4. Start the site with the same secret in `DRUXT_SOCKETS_SECRET`.

For 15 seconds after a change, a page adds a `Cache-Control` header to its requests to
Drupal. Where the site and Drupal are on different origins and `cors.config` lists its
`allowedHeaders` by name, add `cache-control` to the list. The browser blocks those
requests otherwise.

Only a purge is told. Something that changes with time alone, such as a page
whose cache runs out at midnight, shows it when it is next opened.

Drupal's bookkeeping tags, for tokens, consumers and sessions, are dropped
before any page hears of them. Set `ignore` to a regular expression to change
which.

## Roles in the sign-in

A signed-in visitor is known by [Simple OAuth](https://www.drupal.org/project/simple_oauth)'s
userinfo endpoint. Drupal does not send roles there on its own. Add the claim
in a module, and list it with Simple OAuth's claims, which keeps only those it
names:

```php
/**
 * Implements hook_simple_oauth_oidc_claims_alter().
 */
function mysite_simple_oauth_oidc_claims_alter(array &$claim_values, array &$context) {
  $claim_values['roles'] = $context['account']->getRoles(TRUE);
}
```

```yaml
# services.yml: Simple OAuth's own list, and roles
parameters:
  simple_oauth.openid.claims:
    - sub
    - name
    - preferred_username
    - email
    - email_verified
    - locale
    - profile
    - updated_at
    - zoneinfo
    - roles
```

The `rolesClaim` option names another claim.

## Checking a role

A claim is what the token says, which is enough to show who is here.
Where a role decides what a client may do, such as an operator opening a
room, use `accountOf` as the `whoIs` option instead: it asks Simple OAuth's
userinfo who the token is, then its debug route, which answers only an
account allowed to `debug simple_oauth tokens`, which roles it acts with.
A 403 there is no role. Give that permission to the roles you check for
and nothing else.

## An account for the server

A handler that reads or writes Drupal, rather than relaying what browsers
say, speaks as a consumer of its own through Simple OAuth's
`client_credentials` grant. Give the consumer a secret, and a role with the
permissions the handlers need. No browser ever holds either.

The server sends the secret, and the tokens of signed-in visitors, to
`druxt.baseUrl` or `drupalUrl` as they are. Use an `https:` address there, unless Drupal is on
the same host or a network you trust.

```js
const { createDrupal } = require('@druxt-contrib/sockets/server')

const drupal = createDrupal({
  drupalUrl,
  clientId: process.env.DRUXT_HUB_CLIENT_ID,
  clientSecret: process.env.DRUXT_HUB_SECRET,
})
const order = await drupal.get(`/jsonapi/commerce_order/default/${uuid}`)
await drupal.patch(`/jsonapi/node/article/${uuid}`, { data: { type, id, attributes } })
```

`get`, `post`, `patch` and `delete` take a JSON:API path and document and
return the parsed answer, or throw with Drupal's first error. The token is
kept until shortly before it expires and fetched again, once, when Drupal
answers 401, which a database put back from a snapshot does. `createDrupal` and `accountOf` take `fetch` as an option.
