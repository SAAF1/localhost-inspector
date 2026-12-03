const localHttpUrl = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i

export function validateStorybookOrigin(url) {
  const input = String(url)
  if (!localHttpUrl.test(input)) throw new TypeError('Expected a loopback HTTP Storybook URL')
  return new URL(input).origin
}

export function parseStorybookIndex(payload, origin) {
  const base = validateStorybookOrigin(origin)
  const legacy = payload?.v === 3
  const entries = legacy ? payload.stories : [4, 5].includes(payload?.v) && payload.entries
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new TypeError('Unsupported Storybook index')
  }

  const stories = []
  for (const entry of Object.values(entries)) {
    if (!entry || !(entry.type === 'story' || (legacy && entry.type === undefined))) continue
    const { id, title, name, importPath } = entry
    if (typeof id !== 'string' || !id || typeof title !== 'string' || typeof name !== 'string') continue
    const componentName = title.split('/').map(part => part.trim()).filter(Boolean).at(-1)
    if (!componentName) continue
    stories.push({
      id, title, componentName, variantName: name, importPath,
      iframeUrl: base + '/iframe.html?id=' + encodeURIComponent(id) + '&viewMode=story',
    })
  }
  return stories
}

export async function fetchStorybookStories(origin, { timeoutMs = 2500 } = {}) {
  let base
  try {
    base = validateStorybookOrigin(origin)
  } catch (error) {
    return { origin, error: error.message, stories: [] }
  }
  const errors = []
  for (const path of ['/index.json', '/stories.json']) {
    try {
      const response = await fetch(base + path, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('HTTP ' + response.status)
      }
      const payload = await response.json()
      const stories = parseStorybookIndex(payload, base)
      return { origin: base, version: payload.v, stories }
    } catch (error) {
      errors.push(path + ': ' + error.message)
    }
  }
  return { origin: base, error: errors.join('; '), stories: [] }
}

function fileStem(path) {
  if (typeof path !== 'string') return ''
  const basename = path.split(/[\\/]/).at(-1)
  return basename.replace(/\.[^.]+$/, '').replace(/\.(?:stories|story)$/i, '').toLowerCase()
}

export function matchStorybookPreviews(components, stories) {
  const matches = new Map()
  for (const component of components) {
    const name = component.name.toLowerCase()
    const stem = fileStem(component.file)
    const previews = stories.filter(story =>
      story.componentName.toLowerCase() === name || (stem && fileStem(story.importPath) === stem))
    if (previews.length) matches.set(component.id, previews)
  }
  return matches
}
