/**
 * The example's names for people: Drupal's for a signed-in visitor, else a
 * guest number. The module names nobody; a site decides.
 */
module.exports = (user, client) =>
  user ? user.preferred_username || user.name : `Guest ${client.id.slice(0, 4)}`
