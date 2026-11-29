export function readKey(record) {
  return /^queue:([a-z0-9-]+)$/.exec(record.sourceIdentity)?.[1]
}
