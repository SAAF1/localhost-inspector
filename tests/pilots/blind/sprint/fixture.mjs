import assert from 'node:assert/strict'

export const sprint = 'Public Studio sample'
export const goalTitles = ['Draft outline', 'Check notes']
export const dailyHeading = /^Daily Update · Day /
export const dashHeading = /^Dashboard$/
export const keys = ['currentSprint', 'dailyUpdates']

export const snap = (page, path) => page.screenshot({ path, animations: 'disabled' })
export const waitDashboard = target => target.getByRole('heading', { name: dashHeading }).waitFor()
export const waitDaily = target => target.getByRole('heading', { name: dailyHeading }).waitFor()

// Read only the task's two app-owned storage entries. The ordinary controls
// generate both user records and their IDs before the exact fixture is reused.
export const readFixture = target => target.locator('body').evaluate((_, keys) => Object.fromEntries(
  keys.map(key => [key, localStorage.getItem(key)]),
), keys)

export const rowFor = (target, title) => target.getByText(title, { exact: true }).locator('../..')

export async function createFixture(page, onSetup = () => {}) {
  await waitDashboard(page)
  await page.getByRole('link', { name: 'New Sprint', exact: true }).click()
  await page.getByRole('heading', { name: 'New Sprint', exact: true }).waitFor()
  await onSetup(page)
  await page.getByRole('textbox', { name: 'Sprint Name' }).fill(sprint)
  for (const [index, title] of goalTitles.entries()) {
    await page.getByRole('textbox', { name: 'Goal Description' }).fill(title)
    await page.getByRole('spinbutton', { name: 'Estimated Hours' }).fill(String(index + 2))
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    await page.getByText(title, { exact: true }).waitFor()
  }
  await page.getByRole('button', { name: 'Start Sprint', exact: true }).click()
  await waitDashboard(page)
  const original = JSON.parse((await readFixture(page)).currentSprint)
  assert.deepEqual(original.goals.map(goal => goal.title), goalTitles)
  assert.ok(original.goals.every(goal => /^\d+$/.test(goal.id)))
  assert.equal(new Set(original.goals.map(goal => goal.id)).size, 2)
  await page.getByRole('link', { name: 'Daily Check-in', exact: true }).click()
  await waitDaily(page)
  const first = rowFor(page, goalTitles[0])
  await first.getByRole('spinbutton', { name: 'Hours', exact: true }).fill('3')
  await first.getByRole('textbox', { name: 'Remark (optional)', exact: true }).fill('Public ordinary note')
  await first.getByRole('checkbox').check()
  await page.getByPlaceholder('What will you focus on today?').fill('Public ordinary plan')
  await page.getByRole('button', { name: 'Save Daily Update', exact: true }).click()
  await waitDashboard(page)
  const fixture = await readFixture(page)
  const updated = JSON.parse(fixture.currentSprint)
  const updates = Object.values(JSON.parse(fixture.dailyUpdates))
  assert.deepEqual(updated.goals, original.goals)
  assert.deepEqual(updated.order.done, [original.goals[0].id])
  assert.deepEqual(updated.order.todo, [original.goals[1].id])
  assert.equal(updates.length, 1)
  assert.equal(updates[0].perGoal[original.goals[0].id].note, 'Public ordinary note')
  assert.equal(updates[0].plan, 'Public ordinary plan')
  await page.getByRole('link', { name: 'Daily Check-in', exact: true }).click()
  await waitDaily(page)
  return fixture
}

const style = (loc, properties) => loc.evaluate((node, properties) => {
  const computed = getComputedStyle(node)
  return Object.fromEntries(properties.map(property => [property, computed.getPropertyValue(property)]))
}, properties)

export const dailyTitle = target => target.getByRole('heading', { name: 'Goals Today', exact: true })
export const planTitle = target => target.getByRole('heading', { name: 'Today\'s Plan (optional)', exact: true })

export async function dailyView(target) {
  await waitDaily(target)
  return {
    headings: { goal: await style(dailyTitle(target), ['font-size']), plan: await style(planTitle(target), ['font-size']) },
    rows: await Promise.all(goalTitles.map(async title => {
      const row = rowFor(target, title)
      return {
        title,
        style: await style(row, ['padding-top', 'border-radius', 'background-color']),
        note: await row.getByRole('textbox', { name: 'Remark (optional)', exact: true }).inputValue(),
        hours: await row.getByRole('spinbutton', { name: 'Hours', exact: true }).inputValue(),
        done: await row.getByRole('checkbox').isChecked(),
      }
    })),
    plan: await target.getByPlaceholder('What will you focus on today?').inputValue(),
  }
}

export async function ordinaryArchive(page) {
  await page.getByRole('link', { name: 'Sprint Review', exact: true }).click()
  await page.getByRole('heading', { name: 'Sprint Review', exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'What went well?', exact: true }).fill('Public ordinary review')
  await page.getByRole('button', { name: 'Complete Sprint', exact: true }).click()
  await waitDashboard(page)
  await page.getByRole('link', { name: 'History', exact: true }).click()
  await page.getByRole('heading', { name: 'History', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await page.getByRole('heading', { name: /^Public Studio sample \(Ended:/ }).waitFor()
  await page.getByText('Public ordinary review', { exact: true }).waitFor()
  for (const title of goalTitles) await page.getByText(title, { exact: true }).first().waitFor()
}
