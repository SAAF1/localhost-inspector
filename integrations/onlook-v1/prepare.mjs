import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative, sep } from 'node:path'
import { onlookSourceFile, onlookSourceKey, prepareOnlook } from './index.mjs'

export function projectUsesTailwind4(root) {
  const packageFile = join(root, 'package.json')
  try {
    const project = JSON.parse(readFileSync(packageFile, 'utf8'))
    const declared = project.dependencies?.tailwindcss ?? project.devDependencies?.tailwindcss
    if (typeof declared !== 'string') return false
    const installed = createRequire(packageFile).resolve('tailwindcss/package.json')
    const pkg = JSON.parse(readFileSync(installed, 'utf8'))
    return pkg.name === 'tailwindcss' && /^4\./.test(pkg.version)
  } catch {
    return false
  }
}

export function onlookRenderSites(appRoot, { enabled = true } = {}) {
  const root = realpathSync(appRoot)
  const sourceRoot = onlookSourceKey(root)
  const eligible = enabled && projectUsesTailwind4(root)
  return {
    name: 'inspector-onlook-radius',
    enforce: 'pre',
    transform: {
      order: 'pre',
      handler(code, id) {
        if (!eligible || !/rounded|border(?:-[\w-]+)?-radius/.test(code)) return
        const file = relative(root, id).split(sep).join('/')
        if (!onlookSourceFile(file)) return
        try {
          // The revision describes authored bytes. Another plugin's generated
          // code cannot stand in for the source that the writer will re-prove.
          if (realpathSync(id) !== join(root, file) || code !== readFileSync(id, 'utf8')) return
          const prepared = prepareOnlook(code, file, sourceRoot)
          if (prepared.sites.length) {
            return { code: prepared.code.toString(), map: prepared.code.generateMap({ source: id, hires: true }) }
          }
        } catch (error) {
          // Syntax outside this adapter stays with the app's own compiler.
          if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error
        }
      },
    },
  }
}
