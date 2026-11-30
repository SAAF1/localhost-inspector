export async function loadDocument(changes) {
  const response = await fetch("/api/document", changes && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { boundary: result.boundary });
  return result;
}

export function currentVariant(document) {
  const id = new URLSearchParams(location.search).get("variant") ?? "original";
  const variant = document.variants.find(item => item.id === id);
  if (!variant) throw new Error("This saved variant could not be found.");
  return variant;
}

export function renderAddress(id) {
  return `/render.html?variant=${encodeURIComponent(id)}`;
}
