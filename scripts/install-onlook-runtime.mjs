import { copyFile } from 'node:fs/promises'

// The installed MV3 extension loads classic scripts and has no Node runtime.
await copyFile(new URL('../node_modules/css-tree/dist/csstree.js', import.meta.url),
  new URL('../extension/onlook-csstree.js', import.meta.url))
await copyFile(new URL('../node_modules/css-tree/LICENSE', import.meta.url),
  new URL('../extension/onlook-csstree.LICENSE', import.meta.url))
