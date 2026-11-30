import { bindRenderedDeclarations } from './rendered-declarations.mjs'
import { preparedStyleProperties, validValue } from '../../journal-values.mjs'
// Inspect the actual stylesheet Vite delivered after its configured CSS pipeline.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parse } from '@babel/parser'

export function cssParser(root) {
  const app = createRequire(join(root, 'package.json'))
  return createRequire(app.resolve('vite'))('postcss')
}
export const cssInput = (style) =>
  '--li-css-' +
  createHash('sha256')
    .update(JSON.stringify([style.css?.file ?? '', style.literal, style.property]))
    .digest('hex')
    .slice(0, 24)
export const cssReady = (style) => cssInput(style) + '-ready'
export function paddingParts(value) {
  const [t, r = t, b = t, l = r] = value.trim().split(/\s+/)
  return [t, r, b, l]
}
export const sides = ['top', 'right', 'bottom', 'left']
const scalar = /^(?:0|\d+(?:\.\d+)?(?:px|rem|em)|var\(--[\w-]+\))$/
export function cssFields(decl) {
  const values = decl.value.trim().split(/\s+/)
  if (decl.prop === 'background-color' && /^(?:#[a-f0-9]{3,8}|[a-z]+|var\(--[\w-]+\))$/i.test(decl.value.trim()))
    return [decl.prop]
  if (!values.every((v) => scalar.test(v))) return []
  // Authored logical shorthands do not establish a physical-side editing
  // contract. The separate emitted Tailwind recipe qualifies at runtime.
  if (decl.prop === 'padding' && values.length <= 4) return sides.map((side) => 'padding-' + side)
  return values.length === 1 && /^(gap|width|height|font-size|border-radius|padding-(?:top|right|bottom|left))$/.test(decl.prop)
    ? [decl.prop]
    : []
}
// Opt-in panel preparation can reuse the existing declaration as the input.
// Shorthands still need their own demonstrated physical mapping.
export function panelCssFields(decl) {
  const existing = cssFields(decl)
  if (existing.length || !preparedStyleProperties.has(decl.prop)) return existing
  const value = decl.value.trim()
  const dimension = /^(?:(?:min|max)-(?:width|height)|line-height|letter-spacing|border-width)$/.test(decl.prop)
  const literal = validValue(decl.prop,value) || (dimension && scalar.test(value)) || /^var\(--[\w-]+\)$/.test(value) ||
    (decl.prop === 'line-height' && /^(?:normal|\d+(?:\.\d+)?)$/.test(value)) ||
    (decl.prop === 'letter-spacing' && value === 'normal')
  return literal ? [decl.prop] : []
}
export function baseRule(rule) {
  for (let parent = rule.parent; parent?.type !== 'root'; parent = parent?.parent) {
    if (!parent || parent.type !== 'atrule' || parent.name !== 'layer') return false
  }
  return true
}

function declarationInputs(styles, decl, base, utilities) {
  return (styles ?? []).filter(style => {
    if (style.css?.mappedDeclarations) return !decl.important && style.css.mappedDeclarations.some(d =>
      d.declaration === decl.prop && d.value === decl.value && d.base === base)
    if (!base) return false
    if (style.utility) return utilities
    return style.css.declaration === decl.prop && style.css.value === decl.value
  })
}

function prepareDeclaration(rule, decl, styles) {
  const base = baseRule(rule)
  const utilities = rule.parent.name === 'layer' && rule.parent.params.trim() === 'utilities'
  const inputs = property => declarationInputs(styles.get(property), decl, base, utilities)
  const readiness = new Set()
  const wrap = (consumers, fallback, property) => {
    const names = consumers.map(style => {
      readiness.add(cssReady(style))
      return cssInput(property ? { ...style, property } : style)
    })
    return [...new Set(names)].sort().reduceRight((value, name) => 'var(' + name + ', ' + value + ')', fallback)
  }
  let value = decl.value
  if (decl.prop === 'padding') {
    const top = inputs('padding-top')
    const reviewed = top.filter(style => style.css?.mappedDeclarations)
    if (reviewed.length) {
      const [first, ...rest] = paddingParts(value)
      value = [wrap(reviewed, first), ...rest].join(' ')
    }
    const sidesPrepared = sides.map(side =>
      inputs('padding-' + side).filter(style => style.css?.declaration === 'padding'))
    if (sidesPrepared.every(owners => owners.length) && cssFields(decl).length === 4) {
      // Each automatic input supplies the entire shorthand. A reviewed top
      // input supplies one side and keeps the other authored values.
      value = wrap(sidesPrepared.flat(), value, 'padding')
    }
  } else if (decl.prop === 'padding-inline' && !/\s+(?![^()]*\))/.test(value)) {
    const left = inputs('padding-left').filter(style => style.utility?.axis === 'inline')
    const right = inputs('padding-right').filter(style => style.utility?.axis === 'inline')
    if (left.length && right.length) value = wrap(left, value) + ' ' + wrap(right, value)
  } else value = wrap(inputs(decl.prop), value)
  for (const marker of [...readiness].sort()) rule.append({ prop: marker, value: '1' })
  decl.value = value
  return readiness.size > 0
}

export function preparedStyles(root, manifest) {
  if (!manifest) return
  const postcss = cssParser(root)
  return {
    name: 'inspector-imported-css',
    enforce: 'post',
    apply: 'serve',
    transform(code, id) {
      const [path, search=''] = id.split('?')
      const direct = new URLSearchParams(search).has('direct')
      if (!path.endsWith('.css') || id.includes('virtual:') || (!direct && !code.includes('__vite__css'))) return
      const inventory = JSON.parse(readFileSync(manifest, 'utf8'))
      if (inventory.preparation?.preparedStyles === 'unavailable') return
      const file = relative(root, path)
      if (direct && (!inventory.panelBindings || !inventory.stylesheetGraph?.sheets.some(s=>s.served.includes(file)))) return
      const statements = direct ? [] : parse(code, { sourceType: 'module' }).program.body
      const source = direct ? {type:'StringLiteral',value:code} : statements
        .flatMap((n) => n.declarations ?? [])
        .find((n) => n.id.name === '__vite__css')?.init
      if (source?.type !== 'StringLiteral') return
      const constants = new Map(statements.flatMap(statement =>
        (statement.declaration ?? statement).declarations ?? []).filter(d => d.init?.type === 'StringLiteral')
        .map(d => [d.id.name, d.init.value]))
      const exported = statements.find(n => n.type === 'ExportDefaultDeclaration')?.declaration
      const members = new Map((exported?.properties ?? []).filter(p => p.type === 'ObjectProperty' && !p.computed)
        .map(p => [p.key.name ?? p.key.value, p.value.type === 'StringLiteral' ? p.value.value : constants.get(p.value.name)]))
      const byClass = new Map()
      for (const site of inventory.sites) {
        for (const style of site.styles ?? [site.style]) {
          if (style?.utility && inventory.utilityEntry && inventory.utilityEntry !== file) continue
          if (
            !style ||
            (!style.utility && !style.css) ||
            (style.css && !(style.css.served ?? [style.css.file]).includes(file))
          )
            continue
          const compiled = style.css?.member && members.get(style.css.member)
          if (style.css?.member && (file !== style.css.file || !compiled || !/^[\w-]+$/.test(compiled))) continue
          const key = style.css?.selector ?? '.' + (compiled || style.literal)
          const styles = byClass.get(key) ?? new Map()
          const consumers = styles.get(style.property) ?? []
          consumers.push(style)
          styles.set(style.property, consumers)
          byClass.set(key, styles)
        }
      }
      const sheet = postcss.parse(source.value)
      const rendered = inventory.panelBindings && inventory.stylesheetGraph?.sheets.some(s => s.served.includes(file))
      const originalValues = new WeakMap()
      if (rendered) sheet.walkDecls(d => originalValues.set(d,d.value))
      let changed = false
      sheet.walkRules((rule) => {
        const literal = rule.selector.slice(1).replace(/\\([.\[\]])/g, '$1')
        const styles = byClass.get(rule.selector) ?? (rule.selector.startsWith('.') && byClass.get('.' + literal))
        if (!styles) return
        for (const decl of [...rule.nodes]) {
          if (decl.type === 'decl' && prepareDeclaration(rule, decl, styles)) changed = true
        }
      })
      const prepared = changed ? sheet.toString() : source.value
      let output = prepared
      if (rendered) {
        try {
          if (bindRenderedDeclarations(sheet,file,originalValues,inventory.sites.some(s=>s.input?.component))) output = sheet.toString()
        } catch (error) {
          this.warn('Rendered declaration preparation unavailable for ' + file + ': ' + error.message)
        }
      }
      if (output !== source.value)
        return {
          code: direct ? output : code.slice(0, source.start) + JSON.stringify(output) + code.slice(source.end),
          map: null,
        }
    },
  }
}
