import children from 'node:child_process'
import { once } from 'node:events'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'

// Public test-only fault at the real async link boundary. The launcher process
// may stop only a ChildProcess handle returned by its own candidate spawn.
if (process.argv[1]?.endsWith('/refresh-smoke/scripts/preview-session.mjs')) {
  const owned = new Map()
  let triggered = false
  const spawn = children.spawn
  const rename = files.rename
  children.spawn = function(command, args, ...options) {
    const child = spawn(command, args, ...options)
    if (args?.[0]?.endsWith('/scripts/flow/serve.mjs') && args[1] === '--source') {
      owned.set('http://127.0.0.1:' + args[3], child)
    }
    return child
  }
  files.rename = async function(from, to) {
    if (!triggered && basename(to) === 'proposal-preview.json') {
      const { proposalOrigin } = JSON.parse(await files.readFile(from, 'utf8'))
      const child = owned.get(proposalOrigin)
      if (child) {
        triggered = true
        const exited = once(child, 'exit')
        child.kill()
        const [code, signal] = await exited
        console.log(JSON.stringify({ fault: 'stopped-owned-listener-before-link', origin: proposalOrigin, pid: child.pid, code, signal }))
      }
    }
    return rename(from, to)
  }
  syncBuiltinESMExports()
}
