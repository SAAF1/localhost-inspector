import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { checkPreviewOff } from './visual-handoff-preview-check.mjs'

export async function observe(_basis, { project }) {
  const endpoint = project.origin
  await checkPreviewOff(endpoint, '8px', '12px')
  const build = createHash('sha256')
  for (const path of ['/', '/identity.css', '/device.css']) {
    const response = await fetch(endpoint + path)
    assert.equal(response.status, 200)
    build.update(Buffer.from(await response.arrayBuffer()))
  }
  return { endpoint, buildId: build.digest('hex'), evidence: [endpoint + '/identity.css', endpoint + '/device.css'] }
}
