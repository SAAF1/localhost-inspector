import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifySource } from '../../source-verification.mjs'

// A small ordinary endpoint serves the exact fixture bytes. A separate browser
// trial evaluates the visual contract of the actual subject application.
export async function observeFixture(t, basis, expected) {
  const server = createServer(async (request, response) => {
    try {
      const file = request.url === '/protected' ? expected.protectedPath : expected.path
      response.end(await readFile(join(basis.source.root, file)))
    } catch { response.writeHead(404).end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const endpoint = 'http://127.0.0.1:' + server.address().port
  return verifySource(basis, async () => {
    const response = await fetch(endpoint)
    assert.equal(response.status, 200)
    const bytes = await response.text()
    assert.equal(bytes, expected.bytes)
    if (expected.protectedPath) {
      assert.equal(await fetch(endpoint + '/protected').then(result => result.text()), expected.protectedBytes)
    }
    return { endpoint, buildId: createHash('sha256').update(bytes).digest('hex'), evidence: [endpoint] }
  })
}
