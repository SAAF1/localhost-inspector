import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { affectsCssProperty, cdpProperties, pixels, sameCssOwner, simpleClass, validCssOwner } from './extension/cdp-css-contract.js'
import { cssParser } from './scripts/flow/prepared-css.mjs'

const exec = promisify(execFile)
const invalid = () => Error('The live class declaration could not be verified in the connected CSS source.')
const localCss = /^\.{1,2}\/[\w./-]+\.css$/i
const importPath = /^(?:url\(\s*)?(['"])([^'"]+)\1(?:\s*\))?$/
const maxFiles = 32

async function trackedStylesheet(root, path) {
  const file = resolve(root, path)
  const name = relative(root, file)
  if (!name || name.startsWith('..') || isAbsolute(name) || name.split('/').includes('node_modules') ||
      !/\.css$/i.test(name) || await realpath(file) !== file || (await stat(file)).size > 2_000_000) throw invalid()
  await exec('git', ['ls-files', '--error-unmatch', '--', name], { cwd: root })
  return { file, name, text: await readFile(file, 'utf8') }
}

async function sourceRule(root, entry, selector, property) {
  const parser = cssParser(root)
  const visited = new Set()
  const matches = []
  async function walk(path) {
    const sheet = await trackedStylesheet(root, path)
    if (visited.has(sheet.name)) return
    if (visited.size === maxFiles) throw invalid()
    visited.add(sheet.name)
    const css = parser.parse(sheet.text, { from: sheet.file })
    css.walkRules(selector, rule => {
      const declarations = rule.nodes.filter(node => node.type === 'decl')
      const related = declarations.filter(node => affectsCssProperty(node.prop.toLowerCase(), property))
      if (related.length) matches.push({ rule, declarations, related, file: sheet.name })
    })
    for (const node of css.nodes) {
      if (node.type !== 'atrule' || node.name !== 'import') continue
      const specifier = importPath.exec(node.params)?.[2]
      if (localCss.test(specifier ?? '')) await walk(resolve(dirname(sheet.file), specifier))
    }
  }
  await walk(entry)
  const [match] = matches
  if (matches.length !== 1 || match.rule.parent.type !== 'root' || match.related.length !== 1 ||
      match.rule.nodes.some(node => !['decl', 'comment'].includes(node.type))) throw invalid()
  const [decl] = match.related
  if (decl.prop !== property || decl.important || !pixels.test(decl.value) || decl.value.length > 30) throw invalid()
  const declarations = match.declarations.map(node => [node.prop, node.value, Boolean(node.important)])
  const revision = createHash('sha256').update(JSON.stringify(declarations)).digest('hex')
  return { owner: { file: match.file, entry, selector, baseline: decl.value, revision }, declarations }
}

export async function qualifyCssSource(binding, request) {
  const { entryPath, kind, selector, property } = request ?? {}
  if (!cdpProperties.includes(property) || typeof selector !== 'string' || !simpleClass.test(selector) ||
      typeof entryPath !== 'string' || entryPath.length > 1500 || !entryPath.startsWith('/')) throw invalid()
  const root = binding.source
  try {
    const path = kind === 'vite' && entryPath.startsWith(root + '/') ? entryPath :
      kind === 'link' ? resolve(root, '.' + entryPath) : null
    if (!path) throw invalid()
    const entry = relative(root, path)
    const proof = await sourceRule(root, entry, selector, property)
    if (!validCssOwner(proof.owner)) throw invalid()
    return proof
  } catch {
    throw invalid()
  }
}

export async function requireCssSource(binding, owner, property) {
  if (!validCssOwner(owner) || !cdpProperties.includes(property)) throw invalid()
  try {
    const proof = await sourceRule(binding.source, owner.entry, owner.selector, property)
    if (sameCssOwner(owner, proof.owner)) return
  } catch {
    // A missing file, parser, or matching declaration all invalidate the receipt.
  }
  throw invalid()
}
