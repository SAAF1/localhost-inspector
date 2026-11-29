import { resolve } from 'node:path'

// One reviewed direct MUI Button call in the pinned public subject. Fail closed
// if either the owning render or that call changes.
const owner = 'export default function SprintSetup() {'
const opening = '<Button variant="contained" onClick={startSprint}>'
const input = '../../inspector-dev/use-sprint-button-size.mjs'

export function sprintButtonBridge() {
  let renderFile
  return {
    name: 'sprint-planner-inspector-button-size',
    apply: 'serve',
    enforce: 'pre',
    configResolved(config) {
      renderFile = resolve(config.root, 'src/pages/SprintSetup/index.jsx')
    },
    transform: {
      order: 'pre',
      handler(code, id) {
        if (id !== renderFile) return
        if (code.split(owner).length !== 2 || code.split(opening).length !== 2) return
        return 'import { useSprintButtonSize } from ' + JSON.stringify(input) + ';\n' + code
          .replace(owner, owner + '\n  const previewButtonSize = useSprintButtonSize();')
          .replace(opening, opening.slice(0, -1) + ' {...previewButtonSize}>')
      },
    },
  }
}
