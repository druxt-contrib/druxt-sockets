# @druxt-contrib/sockets

[![npm](https://img.shields.io/npm/v/@druxt-contrib/sockets)](https://www.npmjs.com/package/@druxt-contrib/sockets)
[![npm@dev](https://img.shields.io/npm/v/@druxt-contrib/sockets/dev)](https://www.npmjs.com/package/@druxt-contrib/sockets/v/dev)
[![CI](https://github.com/druxt-contrib/druxt-sockets/actions/workflows/ci.yml/badge.svg?branch=0.x)](https://github.com/druxt-contrib/druxt-sockets/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/druxt-contrib/druxt-sockets/branch/0.x/graph/badge.svg)](https://codecov.io/gh/druxt-contrib/druxt-sockets)
[![Known Vulnerabilities](https://snyk.io/test/github/druxt-contrib/druxt-sockets/badge.svg?targetFile=package.json)](https://snyk.io/test/github/druxt-contrib/druxt-sockets?targetFile=package.json)
[![Discord](https://img.shields.io/discord/753866667590680587?label=discord&logo=discord&logoColor=white)](https://discord.druxtjs.org)

Live updates for [Druxt](https://druxtjs.org) over a WebSocket.

## Commands

```bash
npm install            # dependencies, and enables the git hooks
npm run build          # build the module
npm test               # unit tests, coverage floor enforced
npm run lint           # every linter except prose
npm run lint:prose     # Vale, after `npm run lint:prose:install` once
npm run example:setup  # Drupal 11 backend on SQLite, then the example's dependencies
npm run example:dev    # the example on http://localhost:3000
npm run test:e2e       # Playwright against the example, backend up
```

`.mise.toml` pins the toolchain and defines the same commands as tasks, so with
[mise](https://mise.jdx.dev) installed, `mise run ci` runs what the pipeline
runs.

## The example application

`example/` holds a Drupal 11 backend and a Nuxt application that loads the
module. `npm run example:setup` provisions the backend without Docker, on
SQLite, with PHP 8.3 or later and Composer on the host; the dev container has
both. The end-to-end and visual tests run against the generated example. See
`example/README.md`.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers getting set up, what to run before
you push, commit messages, the coverage floor and the visual baselines.
[AGENTS.md](AGENTS.md) sets out the same rules for a coding agent working in
this repository.

## Licence

[MIT](LICENSE)
