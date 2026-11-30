import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function artifactIdentity(root) {
  const hash = createHash('sha256')
  async function visit(directory, prefix) {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await visit(path, name + '/')
      else if (entry.isFile()) {
        const content = await readFile(path)
        hash.update(JSON.stringify([name, content.length])).update(content)
      } else throw Error('The ordinary review build contains an unsupported file.')
    }
  }
  await visit(root, '')
  return hash.digest('hex')
}

async function buildOrdinaryApp(root, outDir, cacheDir, signal) {
  const child = fork(new URL('./ordinary-review-build.mjs', import.meta.url), [outDir, cacheDir], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [], timeout: 300_000, signal,
  })
  let base
  child.on('message', message => { base = message.base })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => code === 0 && typeof base === 'string'
      ? resolve() : reject(Error('The ordinary application build failed. Check the project build output.')))
  })
  return base
}

// Each review serves a frozen ordinary build, independently of Studio's Vite
// transforms and pending projections. The human reviewer checks the design.
export function ordinarySourceReview() {
  const sessions = new Map()
  const building = new Map()
  let closed = false

  async function dispose(id) {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    clearTimeout(session.timer)
    try { await session.server.close() } finally { await rm(session.directory, { recursive: true, force: true }) }
  }

  return {
    async begin({ stage, basis, record, alternatives }) {
      if (closed) throw Error('The review server is closing.')
      const root = await realpath(stage === 'candidate' ? record.appRoot : record.sourceRoot)
      if (building.has(root)) throw Error('A review build is already starting for this source.')
      const controller = new AbortController()
      building.set(root, controller)
      let directory, server
      try {
        const local = createRequire(join(root, 'package.json'))
        const { preview } = await import(pathToFileURL(local.resolve('vite')))
        directory = await mkdtemp(join(tmpdir(), 'inspector-ordinary-review-'))
        const outDir = join(directory, 'dist')
        const base = await buildOrdinaryApp(root, outDir, join(directory, 'cache'), controller.signal)
        const options = { configFile: false, root, base, build: { outDir } }
        const buildId = await artifactIdentity(outDir)
        server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0, open: false, strictPort: true } })
        const address = server.httpServer.address()
        if (closed || !address || address.address !== '127.0.0.1') throw Error('Could not open the local ordinary review.')
        const origin = 'http://127.0.0.1:' + address.port
        const page = new URL(alternatives?.context?.route ?? alternatives?.route ?? record.context?.page ?? '/', origin)
        if (page.origin !== origin) throw Error('The review page must belong to the ordinary application.')
        const url = page.href
        const session = { directory, server, basis: JSON.stringify(basis), stage, buildId, visited: false }
        server.httpServer.prependListener('request', (request, response) => {
          if (request.method !== 'GET' || request.headers['sec-fetch-dest'] !== 'document') return
          const loaded = new URL(request.url, origin)
          if (loaded.pathname !== page.pathname || loaded.search !== page.search) return
          response.on('finish', () => {
            if (response.statusCode === 200 && String(response.getHeader('content-type')).includes('text/html')) session.visited = true
          })
        })
        session.timer = setTimeout(() => { void dispose(url).catch(() => {}) }, 15 * 60 * 1000)
        session.timer.unref()
        sessions.set(url, session)
        return { url, buildId }
      } catch (error) {
        if (server) await server.close()
        if (directory) await rm(directory, { recursive: true, force: true })
        throw error
      } finally { building.delete(root) }
    },
    async observe({ stage, basis, review, confirmation }) {
      const session = sessions.get(review?.url)
      if (!session || session.stage !== stage || session.basis !== JSON.stringify(basis) || review.buildId !== session.buildId) {
        throw Error('The ordinary source review changed. Open a fresh review.')
      }
      if (!session.visited) throw Error('Open the ordinary application and check the requested design.')
      const outcome = confirmation?.outcome?.trim(), protectedBehavior = confirmation?.protectedBehavior?.trim()
      if (!outcome || !protectedBehavior) throw Error('Record the observed result and the unaffected behavior you checked.')
      await dispose(review.url)
      return { endpoint: review.url, buildId: session.buildId, evidence: [outcome, protectedBehavior] }
    },
    async close() {
      closed = true
      for (const controller of building.values()) controller.abort()
      await Promise.all([...sessions.keys()].map(dispose))
    },
  }
}
