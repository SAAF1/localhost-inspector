// Run from the reviewed checkout. Project build plugins sometimes use cwd for
// route generation even when Vite's root is set explicitly.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localReviewAssetBase } from './ordinary-review-base.mjs'

const [output, cache] = process.argv.slice(2)
const root = process.cwd()
const local = createRequire(join(root, 'package.json'))
const { build } = await import(pathToFileURL(local.resolve('vite')))
let base
await build({ root, cacheDir: cache, mode: 'production', build: { outDir: output, emptyOutDir: true, write: true, watch: null },
  plugins: [{
    name: 'inspector-local-review-base',
    enforce: 'post',
    config: {
      order: 'post',
      handler(config) {
        const localBase = localReviewAssetBase(config.base)
        if (localBase !== config.base) return { base: localBase }
      },
    },
    configResolved(config) { base = config.base },
  }] })
process.send?.({ base })
