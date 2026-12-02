import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { applyDirectSourceEdits, parseSourceLocation } from './source-direct-apply.mjs'
import { createFileSnapshot, finalizeFileSnapshot, listSnapshots, popAndRestoreSnapshot, recordAppliedSnapshot, removeSnapshot, verifyAndGuardSnapshot } from './source-snapshots.mjs'

const exec = promisify(execFile)
const defaultModel = process.env.INSPECTOR_FAST_MODEL || 'claude-haiku-5-5'
const defaultTimeoutMs = Number(process.env.INSPECTOR_APPLY_TIMEOUT_MS || 45_000)
const ignoredSearchDirs = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.svelte-kit', '.turbo', 'coverage', '.cache', 'out'])
const searchableSourceFile = /\.(tsx|jsx|ts|js|mjs|cjs|html|vue|svelte|mdx)$/i

export async function resolveClaudeBinary() {
  if (process.env.INSPECTOR_CLI_BIN) return process.env.INSPECTOR_CLI_BIN
  for (const candidate of [join(homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) {
    if (await access(candidate, constants.X_OK).then(() => true, () => false)) return candidate
  }
  return 'claude'
}

async function readCodeSnippet(repoRoot, loc) {
  if (!loc) return null
  try {
    const root = await realpath(repoRoot)
    const target = await realpath(resolve(root, loc.file))
    const rel = relative(root, target)
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null
    const lines = (await readFile(target, 'utf8')).split('\n')
    const start = Math.max(1, loc.line - 20)
    const end = Math.min(lines.length, loc.line + 20)
    const numbered = lines.slice(start - 1, end).map((text, idx) => `${start + idx}: ${text}`).join('\n')
    return { file: rel.split(sep).join('/'), start, end, snippet: numbered }
  } catch {
    return null
  }
}

async function findTextEditHints(repoRoot, edit, { maxFiles = 600, maxMatches = 3 } = {}) {
  const isTextEdit = edit?.property === 'text' || edit?.target?.kind === 'text'
  const needle = typeof edit?.before === 'string' ? edit.before.trim() : ''
  if (!isTextEdit || needle.length < 2) return []
  let root
  try { root = await realpath(repoRoot) } catch { return [] }
  const srcDir = join(root, 'src')
  const startDir = await stat(srcDir).then(info => (info.isDirectory() ? srcDir : root), () => root)
  const queue = [startDir]
  const matches = []
  let scanned = 0
  while (queue.length && scanned < maxFiles && matches.length < maxMatches) {
    const dir = queue.shift()
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (scanned >= maxFiles || matches.length >= maxMatches) break
      if (entry.isDirectory()) {
        if (!ignoredSearchDirs.has(entry.name) && !entry.name.startsWith('.')) queue.push(join(dir, entry.name))
        continue
      }
      if (!entry.isFile() || !searchableSourceFile.test(entry.name)) continue
      const fullPath = join(dir, entry.name)
      const info = await stat(fullPath).catch(() => null)
      if (!info || info.size > 512 * 1024) continue
      scanned++
      const content = await readFile(fullPath, 'utf8').catch(() => null)
      if (!content) continue
      const idx = content.indexOf(needle)
      if (idx < 0) continue
      const line = content.slice(0, idx).split('\n').length
      const rel = relative(root, fullPath).split(sep).join('/')
      if (rel && !rel.startsWith('..')) matches.push({ file: rel, line, column: null })
    }
  }
  return matches
}

function snapshotMetadataFor(edits) {
  return {
    label: edits.length === 1 ? `AI ${edits[0].property} edit` : `AI ${edits.length} edits`,
    mode: 'ai-cli',
    editIds: edits.map(edit => edit.id),
    changes: edits.map(edit => ({
      id: edit.id,
      element: edit.target?.slot || edit.target?.id || edit.target?.tag || 'Element',
      property: edit.property,
      before: edit.before,
      requested: edit.requested,
    })),
  }
}

export async function buildFastApplyPrompt(repoRoot, edits) {
  const hintedFiles = new Set()
  const sections = []
  for (const edit of edits) {
    const loc = parseSourceLocation(edit.sourceLocation ?? edit.target?.sourceLocation)
    const hints = loc ? [loc] : await findTextEditHints(repoRoot, edit)
    const snippets = []
    for (const hint of hints) {
      const snippet = await readCodeSnippet(repoRoot, hint)
      if (snippet) {
        hintedFiles.add(snippet.file)
        snippets.push({ hint, snippet })
      }
    }
    const desc = [
      `- Edit ID: ${edit.id}`,
      `  Route: ${edit.route}`,
      `  Property: ${edit.property}`,
      `  Change: ${edit.before} -> ${edit.requested}`,
      edit.component?.name ? `  Component: ${edit.component.name}${edit.component.prop ? ' (prop: ' + edit.component.prop + ')' : ''}` : null,
      edit.colorToken ? `  Color token: ${edit.colorToken.name} (${edit.colorToken.source})` : null,
      edit.spacingToken ? `  Spacing token: ${edit.spacingToken.name} (${edit.spacingToken.source})` : null,
      edit.target?.tag ? `  Element: <${edit.target.tag}>${edit.target.id ? '#' + edit.target.id : ''}${edit.target.slot ? ' slot=' + edit.target.slot : ''}` : null,
      ...snippets.map(({ hint }) => `  Exact source hint: ${hint.file}:${hint.line}${hint.column !== null ? ':' + hint.column : ''}`),
    ].filter(Boolean).join('\n')
    const codeBlocks = snippets.map(({ snippet }) =>
      `  Code (${snippet.file} lines ${snippet.start}-${snippet.end}):\n\`\`\`\n${snippet.snippet}\n\`\`\``)
    sections.push(codeBlocks.length ? `${desc}\n${codeBlocks.join('\n')}` : desc)
  }

  const prompt = [
    'Apply these UI edits directly to the repository source files as fast and cleanly as possible.',
    'Rules:',
    '1. Use the exact source hints and snippets below to edit on Turn 1 without broad repo searching.',
    '2. Edit ONLY the JSX classes, style props, component props, JSX text content, or CSS declarations needed for the requested changes.',
    '3. NEVER modify React hooks, component export signatures, or root config files so React Fast Refresh preserves live app state.',
    '4. Match the project’s existing styling conventions (Tailwind classes, CSS variables, etc.). Avoid inline style={{}} unless the file already uses it.',
    '5. Scope rule: if the source hint is inside a shared UI primitive (like components/ui/card.tsx or components/ui/button.tsx), prefer applying the change at the specific page/feature call site (for example by passing a className or prop on that route) rather than changing every instance across the whole app, unless the user explicitly edited a shared template.',
    '6. If an edit’s requested change is ALREADY present in the source file, include its ID in appliedIds (not skipped) so it retires cleanly. Only put an edit in skipped if its target is genuinely ambiguous or unsafe.',
    '7. End with a single JSON block: {"appliedIds":["..."],"skipped":[{"id":"...","reason":"..."}],"files":["relative/path"]}',
    '',
    'Edits to apply:',
    ...sections,
  ].join('\n')

  return { prompt, hintedFiles: [...hintedFiles] }
}

function parseWorkerResult(stdout, fallbackIds) {
  const text = String(stdout || '').trim()
  const jsonMatch = text.match(/\{[\s\S]*"appliedIds"[\s\S]*\}/)
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0])
      return {
        appliedIds: Array.isArray(parsed.appliedIds) ? parsed.appliedIds : fallbackIds,
        skipped: Array.isArray(parsed.skipped) ? parsed.skipped : [],
        files: Array.isArray(parsed.files) ? parsed.files : [],
      }
    } catch { /* fall through */ }
  }
  return { appliedIds: fallbackIds, skipped: [], files: [] }
}

export async function runFastCliApply(repoRoot, edits, { stateDir, bindingId, cliRunner } = {}) {
  const startedAt = Date.now()
  const { prompt, hintedFiles } = await buildFastApplyPrompt(repoRoot, edits)
  const snapshot = hintedFiles.length && stateDir && bindingId
    ? await createFileSnapshot(stateDir, bindingId, repoRoot, hintedFiles, snapshotMetadataFor(edits))
    : null

  const run = cliRunner ?? (async (cwd, text) => {
    const bin = await resolveClaudeBinary()
    const args = [
      '-p', text,
      '--model', defaultModel,
      '--no-session-persistence',
      '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}',
      '--allowedTools', 'Read,Edit,Grep,Glob',
      '--permission-mode', 'acceptEdits',
    ]
    const result = await exec(bin, args, { cwd, timeout: defaultTimeoutMs, maxBuffer: 2 * 1024 * 1024 })
    return result.stdout
  })

  try {
    const stdout = await run(repoRoot, prompt)
    const parsed = parseWorkerResult(stdout, edits.map(edit => edit.id))
    const appliedSet = new Set(parsed.appliedIds)
    const appliedEdits = edits.filter(edit => appliedSet.has(edit.id))
    let snapshotId = snapshot?.id ?? null

    if (snapshot) {
      const guard = await verifyAndGuardSnapshot(repoRoot, snapshot)
      if (!guard.ok) {
        await removeSnapshot(stateDir, bindingId, snapshot.id).catch(() => {})
        return { ok: false, reverted: true, error: guard.error, appliedIds: [],
          skipped: edits.map(edit => ({ id: edit.id, reason: guard.error })), snapshotId: null, durationMs: Date.now() - startedAt }
      }
      if (!parsed.appliedIds.length) {
        await removeSnapshot(stateDir, bindingId, snapshot.id).catch(() => {})
        snapshotId = null
      } else {
        await finalizeFileSnapshot(stateDir, bindingId, repoRoot, snapshot.id, {
          ...snapshotMetadataFor(appliedEdits.length ? appliedEdits : edits), extraFiles: parsed.files,
        })
      }
    } else if (parsed.appliedIds.length && stateDir && bindingId) {
      const recorded = await recordAppliedSnapshot(stateDir, bindingId, repoRoot, parsed.files,
        snapshotMetadataFor(appliedEdits.length ? appliedEdits : edits))
      snapshotId = recorded.id
    }

    return { ok: true, ...parsed, snapshotId, durationMs: Date.now() - startedAt }
  } catch (error) {
    if (snapshot) {
      await verifyAndGuardSnapshot(repoRoot, snapshot).catch(() => {})
      await removeSnapshot(stateDir, bindingId, snapshot.id).catch(() => {})
    }
    return { ok: false, error: error.message, appliedIds: [],
      skipped: edits.map(edit => ({ id: edit.id, reason: error.message })), snapshotId: null, durationMs: Date.now() - startedAt }
  }
}

export async function undoSnapshotWithAiFallback(stateDir, bindingId, repoRoot, snapshotId, { cliRunner } = {}) {
  try {
    return await popAndRestoreSnapshot(stateDir, bindingId, repoRoot, snapshotId)
  } catch (error) {
    if (!/Cannot safely undo|cannot be automatically undone/i.test(error.message)) throw error
  }
  const snapshots = await listSnapshots(stateDir, bindingId)
  const target = snapshotId ? snapshots.find(item => item.id === snapshotId) : snapshots.at(-1)
  if (!target) throw Error('Source snapshot not found')
  const filesList = target.files.length ? target.files.join(', ') : '(locate in repo)'
  const changesText = (target.changes ?? []).map(change =>
    `- Revert ${change.property} on ${change.element || 'element'}: change back from "${change.requested}" to "${change.before}"`,
  ).join('\n') || `- Revert: ${target.label}`
  const prompt = [
    'Surgically undo ONLY the specific earlier UI change(s) listed below while preserving all other later edits in the same file(s).',
    `Target file(s): ${filesList}`,
    'Changes to revert:',
    changesText,
    'Rules:',
    '1. Reverse ONLY the listed property/text changes back to their previous values.',
    '2. Keep all unrelated or later edits in the same file intact.',
    '3. End with a single JSON block: {"reverted":true,"files":["relative/path"]}',
  ].join('\n')

  const safety = target.files.length
    ? await createFileSnapshot(stateDir, bindingId, repoRoot, target.files, { label: 'undo-safety', mode: 'ai-undo' })
    : null
  const run = cliRunner ?? (async (cwd, text) => {
    const bin = await resolveClaudeBinary()
    const args = [
      '-p', text,
      '--model', defaultModel,
      '--no-session-persistence',
      '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}',
      '--allowedTools', 'Read,Edit,Grep,Glob',
      '--permission-mode', 'acceptEdits',
    ]
    const result = await exec(bin, args, { cwd, timeout: defaultTimeoutMs, maxBuffer: 2 * 1024 * 1024 })
    return result.stdout
  })

  try {
    await run(repoRoot, prompt)
    if (safety) {
      const guard = await verifyAndGuardSnapshot(repoRoot, safety)
      await removeSnapshot(stateDir, bindingId, safety.id).catch(() => {})
      if (!guard.ok) throw Error(guard.error)
    }
    await removeSnapshot(stateDir, bindingId, target.id)
    const remaining = await listSnapshots(stateDir, bindingId)
    return {
      id: target.id,
      label: target.label,
      mode: 'ai-undo',
      editIds: target.editIds,
      restoredFiles: target.files,
      remainingSnapshots: remaining.length,
    }
  } catch (err) {
    if (safety) await removeSnapshot(stateDir, bindingId, safety.id).catch(() => {})
    throw err
  }
}

export function createSourceApplyManager({ stateDir, onApplied, cliRunner } = {}) {
  const jobs = new Map()

  async function startApply(binding, edits) {
    if (!edits.length) return { status: 'idle', directAppliedIds: [], queuedCount: 0, snapshotIds: [] }
    if (jobs.get(binding.id)?.status === 'applying') {
      throw Error('A background source apply is already running for this project')
    }

    const startedAt = Date.now()
    const direct = await applyDirectSourceEdits(binding.source, edits, { stateDir, bindingId: binding.id })
    const directAppliedIds = direct.applied.map(edit => edit.id)
    const remaining = direct.fallback.map(item => item.edit)
    const snapshotIds = direct.snapshotId ? [direct.snapshotId] : []

    if (directAppliedIds.length && onApplied) {
      await onApplied(binding, directAppliedIds, { mode: 'direct', snapshotId: direct.snapshotId })
    }

    if (!remaining.length) {
      const done = { jobId: randomUUID(), status: 'applied', directAppliedIds, aiAppliedIds: [],
        appliedIds: directAppliedIds, skipped: [], snapshotIds, durationMs: Date.now() - startedAt, error: null }
      jobs.set(binding.id, done)
      return done
    }

    const distinctQueued = new Set(remaining.map(edit => edit.group ?? edit.id)).size
    const job = { jobId: randomUUID(), status: 'applying', directAppliedIds, aiAppliedIds: [],
      appliedIds: [...directAppliedIds], queuedCount: distinctQueued, skipped: [], snapshotIds,
      durationMs: Date.now() - startedAt, error: null }
    jobs.set(binding.id, job)

    void runFastCliApply(binding.source, remaining, { stateDir, bindingId: binding.id, cliRunner })
      .then(async result => {
        if (result.snapshotId) job.snapshotIds.push(result.snapshotId)
        job.aiAppliedIds = result.appliedIds ?? []
        job.appliedIds = [...new Set([...job.directAppliedIds, ...job.aiAppliedIds])]
        job.skipped = result.skipped ?? []
        job.durationMs = Date.now() - startedAt
        if (job.aiAppliedIds.length && onApplied) {
          await onApplied(binding, job.aiAppliedIds, { mode: 'ai-cli', snapshotId: result.snapshotId })
        }
        job.status = result.ok ? 'applied' : 'error'
        job.error = result.ok ? null : result.error
      })
      .catch(error => {
        job.status = 'error'
        job.error = error.message
        job.durationMs = Date.now() - startedAt
      })

    return { ...job }
  }

  function getStatus(bindingId) {
    return jobs.get(bindingId) ?? { status: 'idle', appliedIds: [], snapshotIds: [], skipped: [], error: null }
  }

  return { startApply, getStatus }
}
