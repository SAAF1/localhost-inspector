import { existsSync } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parse } from '@babel/parser'
import { detectStyling } from './scripts/flow/token-inventory.mjs'
import MagicString from 'magic-string'
import { createFileSnapshot, finalizeFileSnapshot, removeSnapshot, verifyAndGuardSnapshot } from './source-snapshots.mjs'
import { applyTailwindTokens, tailwindUpdateForEdit } from './tailwind-class-map.mjs'

export function parseSourceLocation(raw) {
  if (typeof raw !== 'string') return null
  const match = /^([^:\s][^:]*\.[jt]sx):(\d+)(?::(\d+))?$/.exec(raw.trim())
  if (!match) return null
  const line = Number.parseInt(match[2], 10)
  const column = match[3] !== undefined ? Number.parseInt(match[3], 10) : null
  if (!Number.isSafeInteger(line) || line < 1) return null
  return { file: match[1], line, column }
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object') return
  visit(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) walkAst(item, visit)
    } else if (value && typeof value.type === 'string') {
      walkAst(value, visit)
    }
  }
}

function findJsxOpeningElement(ast, line, column) {
  const candidates = []
  walkAst(ast, node => {
    if (node.type !== 'JSXOpeningElement' || !node.loc?.start) return
    if (node.loc.start.line === line) candidates.push(node)
  })
  if (!candidates.length) return null
  if (column !== null) {
    return candidates.find(node => node.loc.start.column === column) ?? null
  }
  return candidates.length === 1 ? candidates[0] : null
}

function readLiteralClassName(opening) {
  const attr = opening.attributes.find(item => item.type === 'JSXAttribute' && item.name?.name === 'className')
  if (!attr) return { kind: 'missing', opening }
  if (attr.value?.type === 'StringLiteral') {
    return { kind: 'literal', value: attr.value.value, start: attr.value.start, end: attr.value.end }
  }
  if (attr.value?.type === 'JSXExpressionContainer' && attr.value.expression?.type === 'StringLiteral') {
    return { kind: 'literal', value: attr.value.expression.value, start: attr.value.expression.start, end: attr.value.expression.end }
  }
  return { kind: 'dynamic' }
}

async function resolveRepoFile(repoRoot, relativeFile) {
  if (isAbsolute(relativeFile)) throw Error('Expected relative source file')
  const root = await realpath(repoRoot)
  const target = await realpath(resolve(root, relativeFile))
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw Error('Source file escapes repository')
  }
  return { absolute: target, relative: rel.split(sep).join('/') }
}

export async function applyDirectSourceEdits(repoRoot, edits, { stateDir, bindingId }) {
  const root = await realpath(repoRoot).catch(() => null)
  const styling = new Map()
  function usesTailwind(dir) {
    if (!styling.has(dir)) {
      try { styling.set(dir, detectStyling(dir).directApply === 'tailwind') } catch { styling.set(dir, false) }
    }
    return styling.get(dir)
  }
  if (!root || !usesTailwind(root)) {
    return { applied: [], fallback: edits.map(edit => ({ edit, reason: 'styling-not-tailwind' })), snapshotId: null }
  }
  const sharedPrimitive = /(?:^|\/)(?:components|packages)\/ui\//i
  const eligibleByFile = new Map()
  const fallback = []

  for (const edit of edits) {
    const loc = parseSourceLocation(edit.sourceLocation ?? edit.target?.sourceLocation)
    const update = tailwindUpdateForEdit(edit)
    const isSharedPrimitive = loc && sharedPrimitive.test(loc.file)
    if (!loc || !update || isSharedPrimitive) {
      fallback.push({
        edit,
        reason: !loc ? 'missing-source-location' : isSharedPrimitive ? 'shared-ui-primitive' : 'unsupported-direct-property',
      })
      continue
    }
    if (!eligibleByFile.has(loc.file)) eligibleByFile.set(loc.file, [])
    eligibleByFile.get(loc.file).push({ edit, loc, update })
  }

  const plannedFiles = []
  const appliedEdits = []

  for (const [relativeFile, items] of eligibleByFile) {
    let resolved
    let code
    try {
      resolved = await resolveRepoFile(root, relativeFile)
      if (sharedPrimitive.test(resolved.absolute)) {
        for (const item of items) fallback.push({ edit: item.edit, reason: 'shared-ui-primitive' })
        continue
      }
      let owner = dirname(resolved.absolute)
      while (owner !== root && !existsSync(join(owner, 'package.json'))) owner = dirname(owner)
      if (!usesTailwind(owner)) {
        for (const item of items) fallback.push({ edit: item.edit, reason: 'styling-not-tailwind' })
        continue
      }
      code = await readFile(resolved.absolute, 'utf8')
    } catch {
      for (const item of items) fallback.push({ edit: item.edit, reason: 'source-file-unreadable' })
      continue
    }

    let ast
    try {
      ast = parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript', 'decorators-legacy', 'importAttributes'] })
    } catch {
      for (const item of items) fallback.push({ edit: item.edit, reason: 'source-parse-failed' })
      continue
    }

    const byElement = new Map()
    for (const item of items) {
      const opening = findJsxOpeningElement(ast, item.loc.line, item.loc.column)
      if (!opening) {
        fallback.push({ edit: item.edit, reason: 'jsx-element-not-found' })
        continue
      }
      if (opening.attributes.some(attr => attr.type === 'JSXAttribute' && attr.name?.name === 'sx')) {
        fallback.push({ edit: item.edit, reason: 'jsx-sx-attribute' })
        continue
      }
      const classInfo = readLiteralClassName(opening)
      if (classInfo.kind === 'dynamic') {
        fallback.push({ edit: item.edit, reason: 'dynamic-classname-expression' })
        continue
      }
      const key = `${opening.start}:${opening.end}`
      if (!byElement.has(key)) byElement.set(key, { classInfo, updates: [], edits: [] })
      const group = byElement.get(key)
      group.updates.push(item.update)
      group.edits.push(item.edit)
    }

    if (!byElement.size) continue
    const magic = new MagicString(code)
    for (const { classInfo, updates, edits: groupEdits } of byElement.values()) {
      if (classInfo.kind === 'literal') {
        const next = applyTailwindTokens(classInfo.value, updates)
        magic.overwrite(classInfo.start, classInfo.end, JSON.stringify(next))
      } else {
        const next = applyTailwindTokens('', updates)
        magic.appendLeft(classInfo.opening.name.end, ` className=${JSON.stringify(next)}`)
      }
      appliedEdits.push(...groupEdits)
    }
    plannedFiles.push({ resolved, nextCode: magic.toString() })
  }

  if (!plannedFiles.length) {
    return { applied: [], fallback, snapshotId: null }
  }

  const snapshot = await createFileSnapshot(
    stateDir,
    bindingId,
    repoRoot,
    plannedFiles.map(item => item.resolved.relative),
    {
      label: appliedEdits.length === 1
        ? `Direct ${appliedEdits[0].property} edit`
        : `Direct ${appliedEdits.length} style edits`,
      mode: 'direct',
      editIds: appliedEdits.map(edit => edit.id),
      changes: appliedEdits.map(edit => ({
        id: edit.id,
        element: edit.target?.slot || edit.target?.id || edit.target?.tag || 'Element',
        property: edit.property,
        before: edit.before,
        requested: edit.requested,
      })),
    },
  )

  for (const { resolved, nextCode } of plannedFiles) {
    await writeFile(resolved.absolute, nextCode, 'utf8')
  }

  const guard = await verifyAndGuardSnapshot(repoRoot, snapshot)
  if (!guard.ok) {
    await removeSnapshot(stateDir, bindingId, snapshot.id)
    return {
      applied: [],
      fallback: [...fallback, ...appliedEdits.map(edit => ({ edit, reason: guard.error }))],
      snapshotId: null,
      reverted: true,
      error: guard.error,
    }
  }

  await finalizeFileSnapshot(stateDir, bindingId, repoRoot, snapshot.id)
  return {
    applied: appliedEdits,
    fallback,
    snapshotId: snapshot.id,
    files: plannedFiles.map(item => item.resolved.relative),
  }
}
