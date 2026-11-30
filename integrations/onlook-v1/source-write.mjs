import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeOnlookRequest } from './donor.mjs'
import { onlookSourceFile, onlookSourceKey, planOnlookRadius, requalifyOnlookRadius } from './index.mjs'
import { projectUsesTailwind4 } from './prepare.mjs'

function qualifiedFile(sourceRoot, owner) {
  const root = realpathSync(sourceRoot)
  if (owner?.sourceRoot !== onlookSourceKey(root) || !onlookSourceFile(owner.file))
    throw Error('This pending radius belongs to another project or source file.')
  if (!projectUsesTailwind4(root)) throw Error('This shared radius needs a Tailwind CSS v4 project.')
  const path = join(root, owner.file)
  if (realpathSync(path) !== path || !statSync(path).isFile())
    throw Error('The shared radius must come from an ordinary project source file.')
  const bytes = readFileSync(path)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  return { path: owner.file, bytes, text }
}

export function requalifyOnlookSource(sourceRoot, owner) {
  const { text } = qualifiedFile(sourceRoot, owner)
  return requalifyOnlookRadius(text, owner)
}

export async function writeOnlookRadius({ sourceRoot, expectedBasis, change }, writeQualifiedSource) {
  let admittedPlan
  let failure
  const response = await writeOnlookRequest(() => writeQualifiedSource({
    sourceRoot,
    expectedBasis,
    admit() {
      const { path, bytes, text } = qualifiedFile(sourceRoot, change.authoredOwner)
      admittedPlan = planOnlookRadius(text, change)
      return { path, before: bytes, after: admittedPlan.generated }
    },
  }), error => { failure = error })
  if (failure) {
    // Surface the failure caught by the donor. Preserve the authority's error
    // code, which distinguishes stale admission and physical write failures.
    throw failure
  }
  if (!response?.result || !admittedPlan) throw Error('The shared radius write could not be acknowledged.')
  const { beforeClass, afterClass, beforeDigest, afterDigest } = admittedPlan
  return { ...response.result, beforeClass, afterClass, beforeDigest, afterDigest }
}
