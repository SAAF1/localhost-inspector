import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Items } from './Items.jsx'
import { queue } from './items.mjs'
import './queue.css'

function Queue() {
  const [reversed, setReversed] = useState(false)
  const [legacyReference, setLegacyReference] = useState(false)
  const [lastRun, setLastRun] = useState('No jobs run')
  const items = queue.map(item => legacyReference && item.id === 'build'
    ? { ...item, sourceIdentity: 'queue:legacy-build' }
    : item)
  if (reversed) items.reverse()

  return (
    <main>
      <h1>Job queue</h1>
      <nav aria-label="Queue controls">
        <button type="button" onClick={() => setReversed(value => !value)}>Reverse</button>
        <button type="button" aria-pressed={legacyReference} onClick={() => setLegacyReference(value => !value)}>Use legacy reference</button>
      </nav>
      <output aria-label="Run history">{lastRun}</output>
      <Items items={items} onRun={item => setLastRun('Ran ' + item.label)} />
      <aside aria-label="Independent card" className="item" style={{ padding: '12px 8px 6px 4px' }}>
        Independent part
      </aside>
    </main>
  )
}

function Details() {
  const id = new URLSearchParams(location.search).get('job')
  const job = queue.find(item => item.id === id)
  return <main><h1>{job?.label ?? 'Unknown job'} details</h1><a href="/">Back to queue</a></main>
}

createRoot(document.getElementById('root')).render(location.pathname === '/details' ? <Details /> : <Queue />)
