import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { declaresVariable, variableName } from './journal-values.mjs'
import { completedEditIds } from './journal-edits.mjs'
import { applyDirectSourceEdits, parseSourceLocation } from './source-direct-apply.mjs'
import { createFileSnapshot, finalizeFileSnapshot, recordAppliedSnapshot, removeSnapshot, verifyAndGuardSnapshot } from './source-snapshots.mjs'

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

async function readSourceFile(repoRoot, file) {
  if (isAbsolute(file)) throw Error('Expected a relative source path.')
  const root = await realpath(repoRoot)
  const target = await realpath(resolve(root, file))
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('Expected a repository source file.')
  return { file: rel.split(sep).join('/'), content: await readFile(target, 'utf8') }
}

async function readCodeSnippet(repoRoot, loc) {
  if (!loc) return null
  try {
    const { file, content } = await readSourceFile(repoRoot, loc.file)
    const lines = content.split('\n')
    const start = Math.max(1, loc.line - 20)
    const end = Math.min(lines.length, loc.line + 20)
    const numbered = lines.slice(start - 1, end).map((text, idx) => `${start + idx}: ${text}`).join('\n')
    return { file, start, end, snippet: numbered }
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
    if (edit.pendingColor?.source) hintedFiles.add(edit.pendingColor.source)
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
      edit.pendingColor ? `  New color definition: declare ${edit.pendingColor.name} = ${edit.pendingColor.value} in ${edit.pendingColor.source} and bind this property to it. Skip if either change cannot be made.` : null,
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
    '6. If an edit’s requested change is ALREADY present in the source file, include its ID in appliedIds and provide alreadyPresent evidence for it: {"id":"...","file":"relative/path","line":1,"source":"exact source line showing the requested change"}. Only put an edit in skipped if its target is genuinely ambiguous or unsafe.',
    '7. End with a single JSON block: {"appliedIds":["..."],"skipped":[{"id":"...","reason":"..."}],"files":["relative/path"],"alreadyPresent":[]}',
    '',
    'Edits to apply:',
    ...sections,
  ].join('\n')

  return { prompt, hintedFiles: [...hintedFiles] }
}

function verifiedSourceLine(id, evidence, files) {
  return Array.isArray(evidence) && evidence.some(item => {
    if (item?.id !== id || typeof item.source !== 'string' || !item.source.trim() || !Number.isSafeInteger(item.line)) return false
    return files.get(item.file)?.split('\n')[item.line - 1]?.trim() === item.source.trim()
  })
}

function parseWorkerResult(stdout, ids) {
  const text = String(stdout ?? '').trim()
  const json = text.match(/(?:^```(?:json)?\s*|\n```(?:json)?\s*)(\{[\s\S]*?\})\s*```$/i)?.[1] ?? text
  let result
  try { result = JSON.parse(json) } catch { throw Error('Source worker returned invalid JSON.') }
  if (!Array.isArray(result?.appliedIds) || !Array.isArray(result.skipped) || !Array.isArray(result.files) ||
      result.files.some(file => typeof file !== 'string' || !file.trim()) ||
      (result.appliedIds.length && !result.files.length) ||
      result.skipped.some(item => typeof item?.reason !== 'string' || !item.reason.trim())) {
    throw Error('Source worker returned an incomplete apply report.')
  }
  const remaining = new Set(ids)
  for (const id of [...result.appliedIds, ...result.skipped.map(item => item.id)]) {
    if (!remaining.delete(id)) throw Error('Source worker reported an unknown or duplicate edit ID.')
  }
  if (remaining.size) throw Error('Source worker did not account for every edit.')
  return { appliedIds: result.appliedIds, skipped: result.skipped, files: result.files, alreadyPresent: result.alreadyPresent ?? [] }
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
    const reportedFiles = new Map()
    for (const path of parsed.files) {
      const { file, content } = await readSourceFile(repoRoot, path)
      reportedFiles.set(file, content)
    }
    const appliedSet = new Set(parsed.appliedIds)
    const appliedEdits = edits.filter(edit => appliedSet.has(edit.id))
    for (const { pendingColor } of appliedEdits) {
      if (!pendingColor) continue
      const { content } = await readSourceFile(repoRoot, pendingColor.source)
      if (!variableName.test(pendingColor.name) || !declaresVariable(content.replace(/\/\*[\s\S]*?\*\//g, ''), pendingColor.name)) {
        throw Error('Source worker did not publish the pending color definition.')
      }
    }
    let snapshotId = snapshot?.id ?? null

    if (snapshot) {
      const guard = await verifyAndGuardSnapshot(repoRoot, snapshot)
      if (!guard.ok) {
        await removeSnapshot(stateDir, bindingId, snapshot.id).catch(() => {})
        return { ok: false, reverted: true, error: guard.error, appliedIds: [],
          skipped: edits.map(edit => ({ id: edit.id, reason: guard.error })), snapshotId: null, durationMs: Date.now() - startedAt }
      }
      const originals = new Map(snapshot.files.map(file => [file.path, file.content]))
      // A claimed write to a captured file has a before-image we can check.
      const unchanged = [...reportedFiles].every(([file, content]) => originals.get(file) === content)
      if (unchanged && !parsed.appliedIds.every(id => verifiedSourceLine(id, parsed.alreadyPresent, reportedFiles))) {
        throw Error('Source worker reported applied edits without a change or verified source line.')
      }
      if (!parsed.appliedIds.length || unchanged) {
        for (const original of snapshot.files) {
          const { content } = await readSourceFile(repoRoot, original.path)
          if (content !== original.content) throw Error('Source worker changed a file without reporting the change.')
        }
        await removeSnapshot(stateDir, bindingId, snapshot.id).catch(() => {})
        snapshotId = null
      } else {
        await finalizeFileSnapshot(stateDir, bindingId, repoRoot, snapshot.id, {
          ...snapshotMetadataFor(appliedEdits), extraFiles: parsed.files,
        })
      }
    } else if (parsed.appliedIds.length && stateDir && bindingId) {
      const recorded = await recordAppliedSnapshot(stateDir, bindingId, repoRoot, parsed.files,
        snapshotMetadataFor(appliedEdits))
      snapshotId = recorded.id
    }

    return { ok: true, appliedIds: parsed.appliedIds, skipped: parsed.skipped, files: parsed.files, snapshotId, durationMs: Date.now() - startedAt }
  } catch (error) {
    let reason = error.message
    if (snapshot) {
      try {
        const guard = await verifyAndGuardSnapshot(repoRoot, snapshot)
        if (!guard.ok) reason += ' ' + guard.error
      } catch (guardError) { reason += ' Could not verify recovery: ' + guardError.message }
    }
    return { ok: false, error: reason, appliedIds: [], recoverySnapshotId: snapshot?.id ?? null,
      skipped: edits.map(edit => ({ id: edit.id, reason })), snapshotId: null, durationMs: Date.now() - startedAt }
  }
}

// A runner's success message cannot establish that later changes survived Undo.
// Preserve the snapshot and surface the conflict when deterministic reversal fails.
export { popAndRestoreSnapshot as undoSnapshotWithAiFallback } from './source-snapshots.mjs'

export function createSourceApplyManager({ stateDir, onApplied, cliRunner } = {}) {
  const jobs = new Map()

  async function startApply(binding, edits) {
    if (!edits.length) return { status: 'idle', directAppliedIds: [], queuedCount: 0, snapshotIds: [] }
    if (jobs.get(binding.id)?.status === 'applying') {
      throw Error('A background source apply is already running for this project')
    }

    // Legacy callers can select a sibling by record ID. Journal groups are
    // keyed by their first record, and selecting that key loads all siblings.
    const submitted = new Set(edits.map(edit => edit.id))
    if (edits.some(edit => edit.group && !submitted.has(edit.group))) {
      throw Error('Select the complete grouped operation before applying it to source.')
    }
    const startedAt = Date.now()
    const direct = await applyDirectSourceEdits(binding.source, edits, { stateDir, bindingId: binding.id })
    const directAppliedIds = direct.applied.map(edit => edit.id)
    const remaining = direct.fallback.map(item => item.edit)
    const snapshotIds = direct.snapshotId ? [direct.snapshotId] : []

    const directCompleted = completedEditIds(edits, directAppliedIds)
    if (directCompleted.length && onApplied) {
      await onApplied(binding, directCompleted, { mode: 'direct', snapshotId: direct.snapshotId })
    }

    if (!remaining.length) {
      const done = { jobId: randomUUID(), status: 'applied', directAppliedIds, aiAppliedIds: [],
        appliedIds: directAppliedIds, skipped: [], snapshotIds, durationMs: Date.now() - startedAt, error: null }
      jobs.set(binding.id, done)
      return done
    }

    const distinctQueued = new Set(remaining.map(edit => edit.group ?? edit.id)).size
    const job = { jobId: randomUUID(), status: 'applying', directAppliedIds, aiAppliedIds: [],
      appliedIds: directCompleted, queuedCount: distinctQueued, skipped: [], snapshotIds,
      durationMs: Date.now() - startedAt, error: null }
    jobs.set(binding.id, job)

    void runFastCliApply(binding.source, remaining, { stateDir, bindingId: binding.id, cliRunner })
      .then(async result => {
        if (result.snapshotId) job.snapshotIds.push(result.snapshotId)
        job.aiAppliedIds = result.appliedIds ?? []
        job.appliedIds = completedEditIds(edits, [...directAppliedIds, ...job.aiAppliedIds])
        job.skipped = result.skipped ?? []
        job.durationMs = Date.now() - startedAt
        if (result.recoverySnapshotId) job.recoverySnapshotId = result.recoverySnapshotId
        const retired = new Set(directCompleted)
        const newlyCompleted = job.appliedIds.filter(id => !retired.has(id))
        if (newlyCompleted.length && onApplied) {
          await onApplied(binding, newlyCompleted, { mode: 'ai-cli', snapshotId: result.snapshotId })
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
