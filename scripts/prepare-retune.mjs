// Prepare the exact Retune donor for classic-script injection during the experiment.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'

const revision = '07e055c86267096d4df08c7c64ba90f7a4d4336f'
const upstream = 'https://raw.githubusercontent.com/khadgi-sujan/retune/' + revision + '/'
const base = 'packages/overlay/src/'
async function pinned(path, expected) {
  let source
  if (process.env.INSPECTOR_RETUNE_SOURCE) {
    source = await readFile(join(process.env.INSPECTOR_RETUNE_SOURCE, path), 'utf8')
  } else {
    const response = await fetch(upstream + path, { signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw Error(`Retune ${path}: HTTP ${response.status}`)
    source = await response.text()
  }
  if (createHash('sha256').update(source).digest('hex') !== expected) throw Error('Retune integrity mismatch: ' + path)
  return source
}
const [engine, styles, utils, notice] = await Promise.all([
  pinned(base + 'engine/live-preview.ts', '1addc6269b9b6c1a506b0937f21982955075c6748f8b4de0750927b6825d3941'),
  pinned(base + 'inspector/styles.ts', '8191c9b8c7bc95b4b529d950bffdb617b76dd534d64b75091822dab77f3e2267'),
  pinned(base + 'utils.ts', '46a87a8496d493180f7859ade723e1c1681ea42d75782be7e9971d0d7cdab6f0'),
  pinned('LICENSE', 'dedb0c917591b280fcd2610d6cc126055236de7c9762f417235f1ab9c83eaac0'),
])
const extract = (source, name) => source.slice(source.indexOf('export function ' + name + '(')).split('\n}\n')[0] + '\n}\n'
const compiled = stripTypeScriptTypes([
  extract(utils, 'camelToKebab'),
  engine.replace('import { camelToKebab } from "../utils";', ''),
  styles.slice(styles.indexOf('export type StyleSource ='), styles.indexOf('/**\n * Get styles scoped')),
].join('\n').replaceAll(/^export /gm, ''), { mode: 'transform' })
const directory = new URL('../extension/retune/', import.meta.url)
await mkdir(directory, { recursive: true })
await Promise.all([
  writeFile(new URL('donor.js', directory), `// Generated Retune ${revision}. See NOTICE.txt.\n;(() => {\n${compiled}\nwindow.LocalhostInspector.retuneDonor = { LivePreviewEngine, getStyleSources }\n})()\n`),
  writeFile(new URL('NOTICE.txt', directory), notice),
])
