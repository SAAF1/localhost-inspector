import assert from 'node:assert/strict'
export const fixtures = Object.freeze({
  unscheduled: ['Public sample catalog index', 'Public sample file shelf'],
  overdue: ['Public sample meeting wrap-up', 'Public sample inventory notes'],
  calendar: ['Public sample calendar check'],
})

const localDay = shift => {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + shift)
  return date.toISOString().slice(0, 10)
}

export async function seed(origin) {
  const rows = []
  for (const [kind, titles] of Object.entries(fixtures)) {
    for (const title of titles) {
      const date = kind === 'overdue' ? localDay(-2) : kind === 'calendar' ? localDay(0) : null
      const result = await fetch(origin + '/api/tasks', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': 'inspector-public-tasker-' + rows.length,
        },
        body: JSON.stringify({ title, date }),
      })
      assert.ok(result.ok, 'Tasker ordinary POST failed: ' + result.status + ' ' + await result.clone().text())
      rows.push({ id: (await result.json()).data.id, title, date })
    }
  }
  return rows
}

export const nav = (view, label) => view.locator('nav[aria-label="Main navigation"]').getByText(label, { exact: true }).click()
export const heading = (view, name) => view.getByRole('heading', { name, exact: true })
export function taskRow(view, title) {
  return view.locator('div.task-list').filter({ has: view.getByRole('article').filter({ has: heading(view, title) }) })
    .and(view.locator('div.task-list:has(> article.task-card)'))
}
export const capturePanel = view => view.locator('aside.card.card--pad').filter({ has: heading(view, 'Capture') })
export const inboxPeer = view => view.locator('div.card.card--pad').filter({ has: heading(view, 'Inbox tasks') })
export const css = (locator, names) => locator.evaluate((node, values) => {
  const style = getComputedStyle(node)
  return values.map(name => style.getPropertyValue(name))
}, names)
export const boxProperties = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-radius']
