// One component's variants as a small live page, served by the project's own Vite server.
// The Design System Sheet shows it in a component card; the full matrix shares the same runtime.
export const SPECIMEN_PATH = '/__inspector-components/specimen'
export const SPECIMEN_ENTRY = '/__inspector-components/specimen.js'

// parts: true shows every part exported from the file (Card, CardHeader, CardTitle…), the named one first.
export function specimenUrl(source, name, { parts = false } = {}) {
  return SPECIMEN_PATH + '?source=' + encodeURIComponent(source) + '&name=' + encodeURIComponent(name) + (parts ? '&parts=1' : '')
}

// Browser code shared by the matrix and specimen entries: error isolation, compound roots and one case.
export const specimenRuntime = `
class CardBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null, triedRoot: false }; }
  static getDerivedStateFromError(error) { return { error: String(error?.message || error) }; }
  componentDidCatch() {
    if (!this.state.triedRoot && this.props.Root) {
      this.setState({ error: null, triedRoot: true });
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement('span', {
        'data-li-matrix-context': 'true',
        title: this.state.error,
        style: { fontSize: 11, color: '#6b7280', background: 'rgba(128,128,128,0.08)', border: '1px dashed rgba(128,128,128,0.3)', borderRadius: 6, padding: '4px 8px' },
      }, 'Requires parent context');
    }
    if (this.state.triedRoot && this.props.Root) {
      return React.createElement(this.props.Root, { defaultOpen: true }, this.props.children);
    }
    return this.props.children;
  }
}

function isComponent(value) {
  return typeof value === 'function' || Boolean(value && typeof value === 'object' && '$$typeof' in value);
}

function findGroupRoot(comp, mod) {
  if (!mod) return null;
  const candidates = Object.keys(mod).filter(k => k !== comp.name && /^[A-Z]/.test(k) && comp.name.startsWith(k));
  candidates.sort((a, b) => b.length - a.length);
  for (const key of candidates) if (isComponent(mod[key])) return mod[key];
  return null;
}

function renderCase(comp, Target, Root, item, text) {
  const props = { ...item.props };
  const child = text ?? (comp.hasChildren || /Button|Badge|Label|Alert|Chip|Tab|Link/i.test(comp.name) ? (item.label === 'default' ? comp.name : item.label) : undefined);
  return React.createElement(CardBoundary, { Root },
    child !== undefined ? React.createElement(Target, props, child) : React.createElement(Target, props));
}
`

export function specimenEntryCode(spec) {
  const cssImports = spec.styleSheets.map(sheet => `import ${JSON.stringify('/' + sheet.replace(/^\/+/, ''))};`).join('\n')
  // Only listed components can be requested; the page never imports an arbitrary path.
  const components = spec.groups.flatMap(group => group.components.map(comp => ({
    name: comp.name, source: comp.source, hasChildren: comp.hasChildren, cases: comp.specimenCases ?? comp.cases,
  })))
  return `
import React, { Component, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
${cssImports}

const COMPONENTS = ${JSON.stringify(components)};
${specimenRuntime}

function postSize() {
  const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
  if (parent !== window) parent.postMessage({ type: 'inspector-specimen-size', height }, location.origin);
}

// A whole family shows each part's default case; each part gets its name as text. Portals and
// overlays are left out so one open layer does not cover the rest.
function chosenCases(params) {
  const named = COMPONENTS.find(item => item.source === params.get('source') && item.name === params.get('name'));
  if (!named) return [];
  if (params.get('parts') !== '1') return named.cases.map(item => ({ comp: named, item, label: item.label }));
  const parts = COMPONENTS.filter(item => item.source === named.source && item !== named && !/Portal|Overlay/.test(item.name));
  return [named, ...parts].slice(0, 8).map(comp => ({ comp, item: comp.cases[0], label: comp.name, text: comp.name }));
}

function Specimen() {
  const params = new URLSearchParams(location.search);
  const cases = chosenCases(params);
  const source = cases[0]?.comp.source;
  const [loaded, setLoaded] = useState(source ? null : { error: 'This component is not in the component matrix.' });

  useEffect(() => {
    if (!source) return;
    import(/* @vite-ignore */ '/' + source.replace(/^\\/+/, ''))
      .then(mod => setLoaded({ mod }), error => setLoaded({ error: String(error?.message || error) }));
  }, []);

  useEffect(() => {
    if (!loaded) return;
    new ResizeObserver(postSize).observe(document.body);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      // Parts that draw nothing on their own, such as a Radix root, leave no empty slot.
      for (const node of document.querySelectorAll('[data-li-specimen-body]')) {
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height) node.parentElement.hidden = true;
      }
      window.__liSpecimenReady = {
        name: params.get('name'),
        cases: document.querySelectorAll('[data-li-specimen-case]:not([hidden])').length,
        contextOnly: document.querySelectorAll('[data-li-matrix-context]').length,
        error: loaded.error ?? null,
      };
      postSize();
    }));
  }, [loaded]);

  const shown = cases.filter(entry => isComponent(loaded?.mod?.[entry.comp.name]));
  const body = !loaded ? 'Loading…'
    : loaded.error || !shown.length ? React.createElement('span', { 'data-li-specimen-error': 'true', style: { fontSize: 11, color: '#b91c1c' } }, loaded.error || params.get('name') + ' is not exported.')
    : shown.map((entry, index) => React.createElement('div', {
      key: index, 'data-li-specimen-case': entry.label,
      style: { display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, minWidth: 96, maxWidth: '100%' },
    },
      React.createElement('div', { 'data-li-specimen-body': 'true', style: { alignSelf: 'stretch', maxWidth: '100%' } },
        renderCase(entry.comp, loaded.mod[entry.comp.name], findGroupRoot(entry.comp, loaded.mod), entry.item, entry.text)),
      React.createElement('span', { style: { fontSize: 10, opacity: 0.55, fontFamily: 'ui-monospace, monospace' } }, entry.label)
    ));
  return React.createElement('main', {
    'data-li-specimen': params.get('name') ?? '',
    style: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 12, padding: 12, boxSizing: 'border-box' },
  }, body);
}

document.documentElement.style.background = 'transparent';
createRoot(document.getElementById('li-specimen-root')).render(React.createElement(Specimen));
`
}
