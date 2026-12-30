const { copyFileSync, mkdirSync, readdirSync } = require('fs')
const { resolve } = require('path')

// The Nuxt module and the server half are CommonJS the way Node loads them, so
// they are copied verbatim. mkdist, driven by the `runtime/` and `components/`
// folder exports, transpiles the browser half.
const COPY = [
  'index.js',
  // All of the server half: its index requires the others.
  ...readdirSync(resolve(__dirname, 'src/server'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => `server/${file}`),
]

module.exports = {
  hooks: {
    'build:extend'() {
      mkdirSync(resolve(__dirname, 'dist/server'), { recursive: true })
      for (const file of COPY) {
        copyFileSync(
          resolve(__dirname, 'src', file),
          resolve(__dirname, 'dist', file)
        )
      }
    },
    'build:extendRollup'(pkg, { rollupConfig }) {
      // Nothing is bundled with rollup; see COPY above.
      rollupConfig.splice(0, rollupConfig.length)
    },
  },
}
