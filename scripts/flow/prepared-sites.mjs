import { markMappedPlacements, mappedHostGate, mappedNativeRecord } from './shared-preview-bindings.mjs'
import { registerCatalogImport } from './record-catalog.mjs'
import { renderOwnerFunction } from './record-render-path.mjs'
import { markRecordCallers, markRecordHost } from './record-scope.mjs'
import { componentFingerprint } from './component-proof.mjs'
import { markSelectedCalls } from './selected-use.mjs'
import { markSourceSelections } from './selection-provenance.mjs'
import { onlyElement } from './component-surface.mjs'
import { classMemberExpression, classJoinPackages, resolvedClassJoin } from './class-composition.mjs'
import { prepareProject } from './prepare-project.mjs'
// Explicit development recipes for qualified JSX sites. An ambiguous opening
// never inherits a previous operation. No application files are rewritten.
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parse } from '@babel/parser'
import { cssInput, cssReady, paddingParts, sides } from './prepared-css.mjs'
import MagicString from 'magic-string'
import { addAuthoredUseMarkers, localBindingNames } from './authored-use.mjs'
import { moduleReference, matchesPreparedOpening, insertInputSubscriptions, preparedOpenings, preparedStyleTargets, preparedRevision } from './prepared-site-qualification.mjs'

const runtime = 'virtual:inspector-prepared'
const runtimeSource = new URL('../../integrations/prepared-input.mjs', import.meta.url)

export function preparedSites(root, manifest, { authoredUseSchema = 0 } = {}) {
  if (!manifest) return
  root = realpathSync(root)
  const read = () => JSON.parse(readFileSync(manifest, 'utf8'))
  const runtimeKey = ({ sites, retiredSites, utilityEntry, buttonAdapter, preparation, recordCatalog }) =>
    JSON.stringify([sites, retiredSites, utilityEntry, buttonAdapter, preparation?.preparedStyles, recordCatalog])
  let publicRecordData = false
  let manifestData = read()
  // Watch the inputs directly. Making generated CSS an import of every
  // prepared component makes an ordinary CSS update recreate React contexts.
  const watchInputs = server => server.watcher.add([manifest, ...new Set(
    manifestData.sites.flatMap(site => (site.dependencies ?? []).map(path => join(root, path))))])
  const styles = new Map()
  let clientContainer
  let compatibleAlias = true
  return {
    name: 'inspector-prepared-sites',
    enforce: 'pre',
    apply: 'serve',
    transformIndexHtml() {
      if (manifestData.bindingError && manifestData.bindingMap?.bindings?.some(spec=>spec.record)) {
        return [{tag:'meta',attrs:{name:'inspector-record-bindings',content:'unavailable'},injectTo:'head'}]
      }
      if (manifestData.preparation?.preparedStyles === 'unavailable') {
        return [{ tag: 'meta', attrs: { name: 'inspector-prepared-styles', content: 'unavailable' }, injectTo: 'head' }]
      }
    },
    config() {
      return { optimizeDeps: { include: ['react', 'react-dom'] } }
    },
    configResolved(config) {
      publicRecordData = config.root === root && config.publicDir === join(root,'public') && config.base === '/'
      const path = '@/components/ui/button'
      const alias = config.resolve.alias.find(({ find }) =>
        typeof find === 'string' ? path === find || path.startsWith(find + '/') : find.test(path),
      )
      compatibleAlias = Boolean(
        alias &&
          typeof alias.find === 'string' &&
          !alias.customResolver &&
          resolve(alias.replacement + path.slice(alias.find.length)) === join(root, 'src/components/ui/button'),
      )
    },
    configureServer(server) {
      clientContainer = server.environments?.client.pluginContainer ?? server.pluginContainer
      watchInputs(server)
      // Some copied workspaces miss native file events. Revalidate the
      // prepared files when the app document is reopened, before Vite can
      // serve a cached module from the previous source revision.
      if (manifestData.boundary) {
        let timer
        let queue = Promise.resolve()
        const refresh = async () => {
          const before = runtimeKey(manifestData)
          try {
            const next = await prepareProject(
              root,
              manifest,
              manifestData.namespace,
              manifestData.boundary,
              server,
              { panelBindings: Boolean(manifestData.panelBindings), bindingMap: manifestData.bindingMap },
            )
            manifestData = next
            if (runtimeKey(next) === before) return
            watchInputs(server)
          } catch (error) {
            server.config.logger.warn('Inspector discovery could not refresh: ' + error.message)
            return
          }
          server.moduleGraph.invalidateAll()
          server.ws.send({ type: 'full-reload' })
        }
        const schedule = (event, file) => {
          const path = relative(root, file)
          const config =
            /^(?:(?:vite|postcss|tailwind)\.config\.[\w]+|package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/.test(
              path,
            )
          if (
            !['add', 'unlink', 'change'].includes(event) ||
            (!config &&
              path !== (manifestData.stylesheetGraph?.entry ?? 'index.html') &&
              !manifestData.stylesheetGraph?.sheets.some((s) => s.file === path) &&
              !manifestData.sites.some(site => site.dependencies?.includes(path)) &&
              !(path.startsWith(manifestData.boundary + '/') && /\.(?:[cm]?[jt]sx?|css)$/.test(path)))
          )
            return
          clearTimeout(timer)
          timer = setTimeout(() => {
            queue = queue.then(refresh)
          }, 100)
        }
        server.watcher.on('all', schedule)
        server.httpServer?.once('close', () => {
          clearTimeout(timer)
          server.watcher.off('all', schedule)
        })
      }
      let stamps
      const stamp = () =>
        [
          ...new Set([
            manifest,
            ...manifestData.sites.flatMap((site) =>
              [site.file, ...(site.dependencies ?? [])].map((file) => join(root, file)),
            ),
          ]),
        ]
          .map((file) => {
            const stat = statSync(file, { throwIfNoEntry: false, bigint: true })
            return stat ? stat.mtimeNs.toString() + ':' + stat.size : '-'
          })
          .join('|')
      stamps = stamp()
      server.middlewares.use((req, res, next) => {
        if (req.headers['sec-fetch-dest'] === 'document' || req.headers['sec-fetch-dest'] === 'iframe') {
          const latest = stamp()
          if (latest !== stamps) {
            manifestData = read()
            stamps = stamp()
            server.moduleGraph.invalidateAll()
          }
        }
        next()
      })
    },
    handleHotUpdate({ file, server, modules }) {
      const changedManifest = file === manifest
      if (changedManifest) {
        const next = read()
        const unchanged = runtimeKey(next) === runtimeKey(manifestData)
        manifestData = next
        if (unchanged) return []
        watchInputs(server)
      }
      const affected = manifestData.sites.filter(
        (site) => changedManifest || site.dependencies?.includes(relative(root, file)),
      )
      if (!affected.length) return
      const path = relative(root,file)
      if (affected.every(site => site.componentProof?.[path])) {
        try {
          const fingerprint=componentFingerprint(readFileSync(file,'utf8'))
          if (affected.every(site=>site.componentProof[path]===fingerprint)) return
        } catch { /* Requalify or retire the prior proof below. */ }
      }
      const dirty = new Set(modules)
      for (const site of affected) {
        for (const mod of server.moduleGraph.getModulesByFile(join(root, site.file)) ?? []) dirty.add(mod)
      }
      for (const mod of dirty) server.moduleGraph.invalidateModule(mod)
      server.ws.send({ type: 'full-reload' })
      return []
    },
    resolveId(id) {
      if (id === 'virtual:inspector-record-contract' || id === 'virtual:inspector-selected-use' || id === runtime || id === 'virtual:inspector-prepared-registry' || styles.has(id)) return '\0' + id
    },
    load(id) {
      if (id === '\0virtual:inspector-record-contract') return readFileSync(new URL('../../integrations/runtime-record-contract.mjs', import.meta.url),'utf8')
      if (id === '\0virtual:inspector-selected-use') return readFileSync(new URL('../../integrations/selected-use.mjs', import.meta.url),'utf8')
      if (id === '\0virtual:inspector-prepared-registry')
        return (
          readFileSync(new URL('../../integrations/prepared-registry.mjs', import.meta.url), 'utf8') +
          '\nreportPreparedSites(' +
          JSON.stringify(Object.fromEntries((manifestData.retiredSites ?? []).map((id) => [id, null]))) +
          ');'
        )
      if (id === '\0' + runtime) return readFileSync(runtimeSource, 'utf8')
      return styles.get(id.slice(1))
    },
    transform: {
      order: 'pre',
      async handler(code, id, options) {
        const file = relative(root, id)
        if (!/\.[jt]sx$/.test(file) || file.startsWith('../') || file.includes('node_modules')) return
        const { namespace, sites } = manifestData
        const nativeEnabled = authoredUseSchema && manifestData.panelBindings && manifestData.bindingMap && !options?.ssr
        const recipes = sites.filter((site) => site.file === file && (nativeEnabled || !site.mapping?.record?.adapter))
        if (!recipes.length && !authoredUseSchema) return
        let tree
        try {
          tree = parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'] })
        } catch (error) {
          if (recipes.length) throw error
          return
        }
        const moduleImports = new Map()
        const joins = new Set()
        if (recipes.some(site => site.moduleClass)) {
          const locals = localBindingNames(tree)
          for (const statement of tree.program.body) {
            if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue
            const spec = statement.specifiers.find(s => s.type === 'ImportDefaultSpecifier')
            if (!spec || locals.has(spec.local.name)) continue
            if (classJoinPackages.has(statement.source.value) && await resolvedClassJoin(clientContainer, statement.source.value, id))
              joins.add(spec.local.name)
            const imported = await this.resolve(statement.source.value, id)
            if (imported?.id.endsWith('.module.css')) moduleImports.set(spec.local.name, relative(root, imported.id))
          }
        }
        const openings = preparedOpenings(tree)
        const out = new MagicString(code)
        const mappedCalls = markMappedPlacements(file, sites, code, tree, out)
        const registeredCatalog = manifestData.panelBindings && !/__liRegisterCatalog|__liDerivedRecord/.test(code) && registerCatalogImport(out,file,manifestData.recordCatalog,tree)
        const revisions = {}
        const registrationsForModule = new Set()
        const dependencies = new Map()
        const subscriptions = new Map()
        const recordRoots = new Set()
        const reserved = new Set()
        const preparedAtOpening = new Map()
        const mappedParameters = new Set()
        const nativeLoaders = []
        for (const [index, site] of recipes.entries()) {
          if (typeof site.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(site.id)) continue
          revisions[site.id] = null
          if (sites.filter((s) => s.id === site.id).length !== 1) continue
          const matches = openings.filter(
            ({ node, owner }) => owner.id.name === site.owner && matchesPreparedOpening(site, code, node),
          )
          if (matches.length !== 1) continue
          const adapter = manifestData.buttonAdapter
          if (
            site.input && !site.input.component &&
            adapter &&
            (!compatibleAlias ||
              !statSync(join(root, adapter.file), { throwIfNoEntry: false }) ||
              createHash('sha256')
                .update(readFileSync(join(root, adapter.file)))
                .digest('hex') !== adapter.digest)
          )
            continue
          const { node, children, owner } = matches[0]
          if (site.moduleClass) {
            const actual = moduleReference(node, moduleImports, joins)
            if (actual?.file !== site.moduleClass.file || actual.member !== site.moduleClass.member) continue
          }
          const attr = (name) => node.attributes.find((a) => a.name?.name === name)
          const targets = preparedStyleTargets(site, node, code)
          if (!targets) continue
          const inputs = site.input ? [site.input, ...(site.additionalInputs ?? [])] : []
          if (inputs.length > 4 || new Set(inputs.map(input=>input.field)).size !== inputs.length ||
              (inputs.length > 1 && !inputs.every(input=>input.component && !input.child && !input.choices &&
                /^[a-zA-Z][a-zA-Z0-9-]{0,59}$/.test(input.field) && input.attribute===input.field &&
                (input.implicit ? !attr(input.attribute) : attr(input.attribute)?.value?.value===input.base)))) continue
          if (!inputs.every(input => {
            const { options, base, attribute, child, choices, verify } = input
            return renderOwnerFunction(tree, owner) && (input.implicit ? input.component && !attr(attribute) && !node.attributes.some(a=>a.type==='JSXSpreadAttribute') : attr(attribute)?.value || child) &&
              Array.isArray(options) && options.includes(base) && options.every(key =>
                typeof key === 'string' && /^[\w-]{1,60}$/.test(key) &&
                (verify?.[key]?.self || verify?.[key]?.child || (input.component && verify?.[key]?.tokens?.length)) &&
                (!(choices || child) || /^[A-Z][\w]*$/.test(choices?.[key] ?? '')))
          })) continue
          let slotTag
          if (site.input?.child) {
            const slots = children.filter(
              (child) =>
                child.type === 'JSXElement' &&
                child.openingElement.selfClosing &&
                code.slice(child.start, child.end) === site.input.child,
            )
            if (slots.length !== 1 || slots[0].openingElement.name.name !== site.input.choices?.[site.input.base])
              continue
            slotTag = slots[0].openingElement.name
          }
          const surface = site.surface && onlyElement(children)?.openingElement
          if (site.surface && (!surface || code.slice(surface.start,surface.end)!==site.surface.opening)) continue
          const revision = preparedRevision(root, namespace, site, code, tree, owner, dependencies)
          if (!revision) continue
          const mappingGate = mappedHostGate(tree, site, owner, out, mappedParameters)
          if (mappingGate === null) continue
          const record = site.mapping?.record
          let nativeInstance
          if (record?.adapter) {
            const native = await mappedNativeRecord({root,file,tree,site,owner,element:matches[0].element,code,index,
              resolveImport:async specifier => (await this.resolve(specifier,id))?.id})
            if (!native) continue
            nativeLoaders.push(native.load)
            subscriptions.set(native.fn, (subscriptions.get(native.fn) ?? '') + native.subscribe)
            nativeInstance = native.instance
          }
          revisions[site.id] = revision
          if (site.input || (!site.moduleClass && targets.some(({ style }) => !style.local && !style.forwarded &&
              !style.css?.selector && !['border-radius', 'font-size'].includes(style.property)))) reserved.add(node.start)
          const prefix = '--li-' + revision.slice(0, 20)
          const fields = site.renderedBindings ? { renderedBindings:true } : {}
          let markers = ''
          if(surface){
            out.appendLeft(surface.attributes.at(-1)?.end ?? surface.name.end, ' data-li-surface="'+revision+'"')
            fields.surface = {tag:site.surface.tag, ready:{}, envelope:[]}
          }
          for (const { style, start, end } of targets) {
            const { property, literal, unit = '', utility } = style
            const variable = site.styles ? prefix + '-' + property : prefix
            // Preserve dynamic inline/sx ownership. The variable is consumed at
            // the original declaration, so hover and media rules still compete normally.
            if (style.inlinePadding) {
              const expression = paddingParts(style.base).map((base, index) =>
                'var(' + prefix + '-padding-' + sides[index] + ', ' + base + ')').join(' ')
              out.overwrite(start, end, JSON.stringify(expression))
              ;(fields.styleInputs ??= {})[property] = { tag: style.tag, property:'padding', expression }
            } else if (style.styleInput) {
              const expression = 'var(' + variable + ', ' + style.base + ')'
              out.overwrite(start, end, JSON.stringify(expression))
              ;(fields.styleInputs ??= {})[property] = { tag: style.tag, expression }
            } else if (style.local) {
              ;(fields.local ??= {})[property] = style.local
            } else if (utility || style.css) {
              const shorthand = style.css?.declaration === 'padding'
              const key = cssInput(shorthand ? { ...style, property: 'padding' } : style)
              if (utility?.axis === 'inline') (fields.logicalInline ??= []).push(property)
              const marker = cssReady(style)
              const registrations = [key, marker]
                .map((name) => '@property ' + name + ' {syntax:"*";inherits:false;}')
                .join(' ')
              let binding = key + ':var(' + variable + ');'
              if (shorthand) {
                const fallback = paddingParts(style.css.value)[sides.indexOf(property.slice(8))]
                binding =
                  key + ':var(' + prefix + '-padding);' + prefix + '-base-' + property + ':' + fallback + ';'
              }
              const selected = '[data-li-revision="' + revision + '"]'
              const selector = style.part === 'surface' ? selected+' > [data-li-surface="'+revision+'"]' : selected
              registrationsForModule.add(registrations + ' ' + selector + '{' + binding + '}')
              if (style.part === 'surface') fields.surface.ready[property] = marker
              else {
                ;(fields.cssReady ??= {})[property] = marker
                if (surface) fields.surface.envelope.push(property)
              }
            } else {
              const fallback = '"var(' + variable + ', " + (' + literal + ') + ' + JSON.stringify(unit + ')')
              out.overwrite(start, end, '(' + fallback + ')')
            }
            if (site.styles) { if (!(fields.styles ??= []).includes(property)) fields.styles.push(property) }
            else fields.style = property
          }
          const choiceValues = []
          for (const [position,input] of inputs.entries()) {
            const { field, options, base, attribute, choices } = input
            const value = attr(attribute)?.value
            const child = input.child
            const state = '__liInput' + index + (position ? '_' + position : '')
            const fn = renderOwnerFunction(tree,owner)
            let declarations = (subscriptions.get(fn) ?? '') +
              '\nconst ' + state + ' = __liUse(' + JSON.stringify(revision) + (inputs.length > 1 ? ',' + JSON.stringify(field) : '') + ');\n'
            if (child) {
              const slot = '__LiSlot' + index
              declarations += 'const ' + slot + ' = ({' +
                options.map(key => JSON.stringify(key) + ':' + choices[key]).join(',') + '})[' +
                state + '] ?? ' + slotTag.name + ';\n'
              out.overwrite(slotTag.start, slotTag.end, slot)
            } else if (input.implicit) {
              // Keep the prop physically absent in the original and empty candidate.
              markers += ' {...(' + state + ' == null ? {} : {' + JSON.stringify(field) + ':' + state + '})}'
            } else {
              const original =
                value.type === 'JSXExpressionContainer'
                  ? code.slice(value.expression.start, value.expression.end)
                  : code.slice(value.start, value.end)
              let override = state
              if (choices) {
                override =
                  '({' +
                  options.map((key) => JSON.stringify(key) + ': <' + choices[key] + ' />').join(',') +
                  '})[' +
                  state +
                  ']'
              }
              out.overwrite(
                value.start,
                value.end,
                '{' + state + ' == null ? (' + original + ') : ' + override + '}',
              )
            }
            const choice = state + ' ?? ' + JSON.stringify(base)
            const descriptor = {field,options,base,verify:input.verify,...(input.component ? {component:input.component} : {})}
            if (position === 0) fields.input = descriptor
            else (fields.additionalInputs ??= []).push(descriptor)
            if (inputs.length === 1) markers += ' data-li-choice={' + choice + '}'
            else choiceValues.push(JSON.stringify(field) + ':' + choice)
            subscriptions.set(fn, declarations)
          }
          if (choiceValues.length) markers += ' data-li-choices={JSON.stringify({' + choiceValues.join(',') + '})}'
          if (fields.local) {
            // Kept on the qualified part so projection also works after a remount.
            for (const layer of ['ordinary', 'utilities']) {
              const properties = Object.keys(fields.local).filter(p => fields.local[p] === layer)
              if (properties.length) markers += ' data-li-local-' + layer + '="' + properties.join(' ') + '"'
            }
          }
          if (authoredUseSchema && manifestData.panelBindings && fields.styles?.includes('border-radius'))
            if (!/__liRecordAttrs|__liRecordProof/.test(code) && markRecordHost(tree, node, owner, file, out)) recordRoots.add(node)
          preparedAtOpening.set(node.start, revision)
          if (site.mapping) {
            fields.styles = fields.styles.filter(property => site.mapping.properties.includes(property))
            fields.mapping = site.mapping.scope
            if (site.mapping.record) fields.record = true
            const absent = targets.filter(({style})=>style.absent)
            if (absent.length) {
              fields.absent = Object.fromEntries(absent.map(({style})=>[style.property,style.guards]))
              fields.absentInputs = Object.fromEntries(absent.map(({style})=>[style.property,style.absentInputs]))
            }
          }
          const contract = { site: site.id, revision, file, ...fields }
          // A render/asChild element can own its own native styling while the
          // surrounding component still supplies the verified public input.
          if (site.input?.component) {
            markers += ' data-li-input-revision="' + revision + '" data-li-input-contract={' +
              JSON.stringify(JSON.stringify(contract)) + '}'
          }
          let revisionAttribute = ' data-li-revision="' + revision + '"'
          if (site.moduleClass) {
            const expression = classMemberExpression(node, joins)
            const reference = code.slice(expression.start, expression.end)
            revisionAttribute = ' data-li-revision={typeof ' + reference + ' === "string" && /^[\\w-]+$/.test(' +
              reference + ') ? "' + revision + '" : undefined}'
          }
          // A native spread may receive an existing contract from its caller.
          // Keep the internal host's fallback identity in a distinct attribute.
          const fallbackHost = site.renderedBindings && node.attributes.some(a=>a.type==='JSXSpreadAttribute')
          if (fallbackHost) revisionAttribute = ' data-li-render-revision="' + revision + '"'
          if (site.mapping) {
            const when = value => mappingGate ? '(' + mappingGate + ' ? ' + value + ' : undefined)' : value
            out.appendLeft(node.attributes.at(-1)?.end ?? node.name.end,
              markers + ' data-li-revision={' + when(JSON.stringify(revision)) + '}' +
              ' data-li-mapped-scope={' + when(JSON.stringify(site.mapping.scope)) + '}' +
              (record ? ' data-li-prepared-instance={' + when(nativeInstance ?? '__liPreviewPlacement.key') + '}' : '') +
              ' data-li-contract={' + when(JSON.stringify(JSON.stringify(contract))) + '}')
          } else out.appendLeft(
            node.attributes.at(-1)?.end ?? node.name.end,
            markers +
              revisionAttribute +
              (fallbackHost ? ' data-li-render-contract={' : ' data-li-contract={') +
              JSON.stringify(JSON.stringify(contract)) +
              '}',
          )
        }
        if (authoredUseSchema) {
          if (manifestData.panelBindings && !/__liRecordAttrs|__liRecordProof/.test(code)) {
            for (const { node, owner } of openings) {
              if (!recordRoots.has(node) && node.attributes.some(a => a.name?.name === 'style') &&
                markRecordHost(tree, node, owner, file, out, true)) recordRoots.add(node)
            }
          }
          if (recordRoots.size) out.prepend('import { recordAttributes as __liRecordAttrs } from "virtual:inspector-prepared-registry";\n')
          const records = manifestData.panelBindings && await markRecordCallers({ root, file, code, tree, out, allowPublic:publicRecordData, catalog:manifestData.recordCatalog, watchFile:path => this.addWatchFile(path),
            resolveImport: async specifier => (await this.resolve(specifier, id))?.id })
          const calls = manifestData.panelBindings && await markSelectedCalls(root,file,code,tree,out,
            async spec => (await this.resolve(spec,id))?.id)
          const selected = manifestData.panelBindings && markSourceSelections(file,code,openings,out)
          const marked = await addAuthoredUseMarkers({
            root, file, code, tree, out, reserved, preparedAtOpening, schema: authoredUseSchema,
            resolveImport: async (specifier) => (await this.resolve(specifier, id))?.id,
          })
          if (!recipes.length) return (registeredCatalog || recordRoots.size || records || selected || marked || calls || mappedCalls) ? { code: out.toString(), map: out.generateMap({ hires: true, source: id }) } : undefined
        }
        // Report known-but-stale sites separately from an absent scene. The registry
        // contains only mappings for modules loaded in this page.
        out.prepend(
          'import { reportPreparedSites as __liReport } from "virtual:inspector-prepared-registry";\n__liReport(' +
            JSON.stringify(revisions) +
            ');\n',
        )
        if (registrationsForModule.size) {
          const css = [...registrationsForModule].join('\n')
          const moduleId = 'virtual:inspector-' + createHash('sha256').update(css).digest('hex') + '.css'
          styles.set(moduleId, css)
          out.prepend('import ' + JSON.stringify(moduleId) + ';\n')
        }
        if (nativeLoaders.length) out.prepend(
          'import { mappedNativeRecordKey as __liNativeRecordKey } from "virtual:inspector-prepared-registry";\n' +
          'import { usePreparedRecordAdapter as __liNativeRecordUse } from "' + runtime + '";\n' +
          nativeLoaders.join('\n') + '\n',
        )
        for (const [fn, declarations] of subscriptions) insertInputSubscriptions(out, fn, declarations)
        if (subscriptions.size && recipes.some(site => site.input))
          out.prepend('import { usePreparedInput as __liUse } from "' + runtime + '";\n')
        return { code: out.toString(), map: out.generateMap({ hires: true, source: id }) }
      },
    },
  }
}
