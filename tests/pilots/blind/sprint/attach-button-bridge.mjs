import assert from 'node:assert/strict'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const buttonSource = 'src/pages/SprintSetup/index.jsx'
export const buttonKey = 'sprint-setup:start-sprint'
export const bridgeEnv = 'INSPECTOR_SPRINT_MUI_BUTTON'

export async function attachButtonBridge(app, moduleDirectory) {
  const src = join(app, 'src/inspector-dev')
  await mkdir(src)
  for (const file of ['button-size-vite.mjs', 'use-sprint-button-size.mjs']) {
    await cp(join(moduleDirectory, file), join(src, file))
  }
  const file = join(app, 'vite.config.js')
  const code = await readFile(file, 'utf8')
  const fixed = '  plugins: [react()],'
  assert.equal(code.split(fixed).length, 2, 'Subject Vite configuration changed')
  const updated = code.replace(fixed,
    '  plugins: [react(), ...(process.env.INSPECTOR_AUTHORED_USE === "1" &&\n' +
    '    process.env.' + bridgeEnv + ' === "1" ? [sprintButtonBridge()] : [])],')
  await writeFile(file, 'import { sprintButtonBridge } from "./src/inspector-dev/button-size-vite.mjs";\n' + updated)
}
