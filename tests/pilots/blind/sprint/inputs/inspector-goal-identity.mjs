export function readKey(goal) {
  const id = goal?.id
  return typeof id === 'string' && id.length > 0 ? id : undefined
}
