export function Items({ items, onRun }) {
  return (
    <section aria-label="Queued jobs">
      {items.map(item => (
        <article key={item.id} className="item" style={{ padding: '12px 8px 6px 4px' }}>
          <h2>{item.label}</h2>
          <a href={'/details?job=' + item.id}>Open {item.label}</a>
          <button type="button" onClick={() => onRun(item)}>Run {item.label}</button>
        </article>
      ))}
    </section>
  )
}
