// The planner API returns its existing numeric task ID as an own data property.
// Inspector separately verifies it against the actual collection and React key.
export function readKey(task) {
  if (!task || typeof task !== 'object') return
  const id = Object.getOwnPropertyDescriptor(task, 'id')?.value
  return Number.isSafeInteger(id) && id > 0 ? id : undefined
}
