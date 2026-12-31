#!/usr/bin/env bash
# What a consumer's install must hold: the module loads, and the files its
# plugins and components are resolved from by path are in the tarball.
set -euo pipefail
cd "$1"
dir=node_modules/@druxt-contrib/sockets
for f in dist/index.js dist/server/index.js dist/server/hub.js \
  dist/runtime/client.js dist/runtime/refresh.js dist/runtime/directive.js \
  dist/runtime/mixins.js dist/components/DruxtSockets.vue \
  dist/components/DruxtPresence.vue templates/plugin.js templates/directive.js; do
  test -f "$dir/$f" || { echo "missing from the tarball: $f" >&2; exit 1; }
done
node -e "
const m = require('@druxt-contrib/sockets')
const s = require('@druxt-contrib/sockets/server')
if (typeof m !== 'function') throw new Error('the module is not a function')
if (typeof s.attachSockets !== 'function') throw new Error('no attachSockets')
console.log('installs and loads:', require('@druxt-contrib/sockets/package.json').version)
"
