import { useLayoutEffect, useRef, useState } from 'react'

const target = 'sprint-setup:start-sprint'
// Undefined keeps the ordinary MUI default and its theme resolution intact.
const muiSize = { default: undefined, sm: 'small', lg: 'large' }

export function useSprintButtonSize() {
  const ref = useRef(null)
  const [size, setChoice] = useState('default')
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || window.localhostInspectorButtonSize) return
    const registration = {
      node,
      setSize(next) {
        if (Object.hasOwn(muiSize, next)) setChoice(next)
      },
    }
    window.localhostInspectorButtonSize = registration
    return () => {
      if (window.localhostInspectorButtonSize === registration) delete window.localhostInspectorButtonSize
    }
  }, [])
  return {
    ref,
    size: muiSize[size],
    'data-slot': 'button',
    'data-inspector-target': target,
    'data-inspector-button-size': size,
  }
}
