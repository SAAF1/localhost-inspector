export const cdpProperties = ['font-size', 'gap']
export const simpleClass = /^\.[a-z_][\w-]{0,119}$/i
export const pixels = /^\d+(?:\.\d+)?px$/
const file = /^(?:[\w.-]+\/)*[\w.-]+\.css$/i

export function validCssOwner(owner) {
  return owner && typeof owner.file === 'string' && typeof owner.entry === 'string' &&
    [owner.file, owner.entry].every(path => path.length <= 240 && file.test(path) &&
      !path.split('/').some(part => ['.', '..', 'node_modules', 'dist', 'build', '.next'].includes(part))) &&
    typeof owner.selector === 'string' && simpleClass.test(owner.selector) &&
    typeof owner.baseline === 'string' && owner.baseline.length <= 30 && pixels.test(owner.baseline) &&
    typeof owner.revision === 'string' && /^[\da-f]{64}$/.test(owner.revision)
}

export const cssOwnerKey = (owner, property) => JSON.stringify([owner.file, owner.selector, property])
export const sameCssOwner = (a, b) => a && b && ['file', 'entry', 'selector', 'baseline', 'revision'].every(key => a[key] === b[key])

export function affectsCssProperty(name, property) {
  return name === property || name === 'all' || (property === 'font-size' && name === 'font') ||
    (property === 'gap' && ['row-gap', 'column-gap', 'grid-gap', 'grid-row-gap', 'grid-column-gap'].includes(name))
}
