// Read only files belonging to the app or its enclosing workspace.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseCssBlocks } from '../../css-tokens.mjs'

function json(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) ?? {} } catch { return {} }
}

export function localFile(root, file) {
  try {
    const path = realpathSync(file)
    if (!relative(root, path).startsWith('../') && statSync(path).isFile()) return path
  } catch { /* Missing or inaccessible source. */ }
}

const ignored = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'storybook-static'])

export function* projectFiles(dir, pattern, skipPackages = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || ignored.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isFile() && pattern.test(entry.name)) yield path
    if (entry.isDirectory() && !(skipPackages && existsSync(join(path, 'package.json')))) {
      yield* projectFiles(path, pattern, skipPackages)
    }
  }
}

function workspaceRoot(root) {
  for (let dir = root;; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) || json(join(dir, 'package.json')).workspaces) return dir
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return root
  }
}

function dependencies(root) {
  const pkg = json(join(root, 'package.json'))
  return { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies }
}

export function major(version) {
  return Number(/^[~^=v\s]*(\d+)(?:\.|$)/.exec(version)?.[1]) || null
}

export function inspectProject(repoRoot) {
  const root = realpathSync(repoRoot)
  const workspace = workspaceRoot(root)
  const deps = { ...dependencies(workspace), ...dependencies(root) }
  const unresolved = [], sheets = new Map(), entries = []
  const source = path => relative(root, path)
  function sheet(path) {
    if (!sheets.has(path)) {
      const statements = []
      const blocks = parseCssBlocks(readFileSync(path, 'utf8'), statements)
      const imports = statements.map(s => /^@import\s+(?:url\(\s*)?["']([^"']+)["']/.exec(s)?.[1]).filter(Boolean)
      const v4 = imports.includes('tailwindcss')
      const v3 = statements.some(s => /^@tailwind\s+(?:base|components|utilities|variants)$/.test(s))
      sheets.set(path, { blocks, imports, directive: v4 ? 4 : v3 ? 3 : null })
    }
    return sheets.get(path)
  }
  const tw = deps.tailwindcss
  if (tw) {
    const configured = json(join(root, 'components.json')).tailwind?.css
    const entry = typeof configured === 'string' && localFile(workspace, resolve(root, configured))
    if (entry && entry.endsWith('.css')) entries.push(entry)
    else for (const path of projectFiles(root, /\.css$/, true)) {
      if (sheet(path).directive) entries.push(path)
    }
  }

  const files = [], visited = new Set()
  function visit(path) {
    if (visited.has(path)) return
    visited.add(path)
    for (const spec of sheet(path).imports) {
      if (!spec.startsWith('.') && !spec.endsWith('.css')) continue
      const target = localFile(workspace, resolve(dirname(path), spec))
      if (target?.endsWith('.css')) visit(target)
      else if (spec.startsWith('.')) unresolved.push({ file: source(path), message: 'Unresolved CSS import: ' + spec })
    }
    files.push(path)
  }
  entries.forEach(visit)
  const directive = files.map(path => sheet(path).directive).find(Boolean)
  const version = major(tw) ?? directive
  const tailwind = tw && [3, 4].includes(version) ? { major: version } : null
  const mui = deps['@mui/material'] ? { major: major(deps['@mui/material']), cssVariables: false } : null
  const styling = { tailwind, mui, directApply: tailwind && directive ? 'tailwind' : null }
  return { root, workspace, styling, entries, files, sheet, source, unresolved }
}
