import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const helper = fileURLToPath(new URL('../local-helper.mjs', import.meta.url))

test('the helper binds a listening server only to its real working directory', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'inspector-helper-test-'))
  const server = createServer((_, response) => response.end('Ready'))
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const port = String(server.address().port)
    const source = await realpath(process.cwd())
    const state = join(temporary, 'state')
    const bind = (directory, workingCopy) => exec(process.execPath,
      [helper, directory, 'bind', port, workingCopy], { timeout: 5000 })

    const { stdout } = await bind(state, source)
    const binding = JSON.parse(stdout)
    assert.equal(binding.origin, 'http://127.0.0.1:' + port)
    assert.equal(binding.source, source)
    assert.deepEqual(JSON.parse(await readFile(join(state, 'bindings.json'), 'utf8')), { [binding.origin]: binding })

    const refusedState = join(temporary, 'refused-state')
    await assert.rejects(bind(refusedState, temporary), /This port is serving a different working copy/)
    await assert.rejects(readFile(join(refusedState, 'bindings.json')), { code: 'ENOENT' })
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await rm(temporary, { recursive: true, force: true })
  }
})
