import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const alternatives = [{ id: 'compact', name: 'Compact' }, { id: 'emphasis', name: 'Emphasis' }]
export const sourceFile = 'src/views/CalendarView.tsx'

const styleByVariant = new Map([['compact', '{ fontSize: 23, letterSpacing: "-0.02em" }'],
  ['emphasis', '{ fontSize: 34, letterSpacing: "0.025em" }']])
const originalHeading = '<h3 className="calendar-monthbar__title">{formatMonthLabel(month)}</h3>'

export async function writePublicDemo(root, set, { keep, broken = false } = {}) {
  const file = join(root, sourceFile)
  const original = await readFile(file, 'utf8')
  assert.ok(original.includes(originalHeading), 'Expected the pinned Calendar owner')
  if (keep) {
    const heading = originalHeading.replace('">', `" style={${styleByVariant.get(keep)}}>`)
    await writeFile(file, original.replace(originalHeading, heading))
    return
  }
  const hook = `
const calendarVariation = "${set}"
const subscribedVariation = (changed: () => void) => {
  const onVariation = (event: Event) => {
    if ((event as CustomEvent<{ set: string }>).detail?.set === calendarVariation) changed()
  }
  window.addEventListener('gui:variation', onVariation)
  return () => window.removeEventListener('gui:variation', onVariation)
}
const currentVariation = () => {
  const value = window.localStorage.getItem(\`gui:variation:\${calendarVariation}\`)
  return value === 'compact' || value === 'emphasis' ? value : 'original'
}
`
  const style = `variation === 'compact' ? ${styleByVariant.get('compact')} : variation === 'emphasis' ? ${styleByVariant.get('emphasis')} : undefined`
  const heading = originalHeading.replace('">', `" data-gui-variation={calendarVariation} data-gui-variant={variation} style={${style}}>`)
  const updated = original.replace("import { useState } from 'react'", "import { useState, useSyncExternalStore } from 'react'")
    .replace('type CalendarViewProps', hook + '\ntype CalendarViewProps')
    .replace('  const [sectionId', "  const variation = useSyncExternalStore(subscribedVariation, currentVariation, () => 'original')\n  const [sectionId")
    .replace(originalHeading, heading)
  await writeFile(file, updated + (broken ? '\nconst invalidAlternative = (\n' : ''))
}
