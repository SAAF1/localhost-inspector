import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { source } from '../authored-source-file.mjs'
import { prepareOnlook, removeOnlookPreparation } from '../integrations/onlook-v1/index.mjs'

const [mode, directory, ...files] = process.argv.slice(2)
if (!['prepare', 'clean'].includes(mode) || !directory || !files.length || new Set(files).size !== files.length)
  throw Error('Usage: node scripts/onlook-prepare.mjs <prepare|clean> <disposable-project-root> <relative JSX file>...')
const root = await realpath(directory)
if (mode === 'prepare') {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const declared = pkg.dependencies?.tailwindcss ?? pkg.devDependencies?.tailwindcss
  if (!/^[~^]?4\./.test(declared ?? '')) throw Error('Onlook radius preparation requires declared Tailwind CSS v4.')
}
const changes = []
for (const file of files) {
  const { path, text } = await source(root, file)
  const next = mode === 'prepare' ? prepareOnlook(text, file) : { text: removeOnlookPreparation(text) }
  if (next.text !== text) changes.push({ file, path, ...next })
}
for (const change of changes) await writeFile(change.path, change.text)
console.log(JSON.stringify({ mode, changed: changes.map(({ file, basis, map }) => ({ file, basis, map })) }, null, 2))
