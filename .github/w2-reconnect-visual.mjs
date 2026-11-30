import { readFile, writeFile } from 'node:fs/promises'

const source = await readFile('tests/browser/occurrence-reconnect.test.mjs', 'utf8')
const row = '    await reconnect.click()'
const review = '    await dialog.getByText(/18px on Quarterly revenue/).waitFor()'
if (!source.includes(row) || !source.includes(review)) throw Error('The recorded visual checkpoints changed.')
const before = "    await h.host.locator('#inspector-panel').screenshot({ path: process.env.W2_EVIDENCE + '/01-row-100.png', scale: 'css' })"
const after = "    await dialog.screenshot({ path: process.env.W2_EVIDENCE + '/02-confirm-100.png', scale: 'css' })"
const instrumented = source.replace(row, [before, row].join('\n')).replace(review, [review, after].join('\n'))
await writeFile('tests/browser/.w2-reconnect-visual.test.mjs', instrumented)
