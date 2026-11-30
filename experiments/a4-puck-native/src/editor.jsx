import { Puck, Render } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import createEmotionCachePlugin from "@puckeditor/plugin-emotion-cache";
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createRegistration } from "a4-registration";
import { currentVariant, loadDocument, renderAddress } from "./document.js";
import "./editor.css";

function Editor({ initialDocument, initialId }) {
  const [saved, setSaved] = useState(initialDocument);
  const [activeId, setActiveId] = useState(initialId);
  const [comparing, setComparing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const basisConflict = error?.boundary === "basis";
  const active = saved.variants.find(item => item.id === activeId);
  const latest = useRef(active.data);
  const inFlight = useRef(false);
  const { config, plugins, viewports, syncHostStyles } = useMemo(() => {
    const registration = createRegistration(initialDocument.basis.scenario);
    const plugins = registration.emotionKey ? [createEmotionCachePlugin(registration.emotionKey)] : registration.plugins;
    return { ...registration, plugins };
  }, [initialDocument]);

  useEffect(() => {
    if (!dirty) return;
    const protectDraft = event => { event.preventDefault(); };
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [dirty]);

  function select(variant) {
    latest.current = variant.data;
    setActiveId(variant.id);
    setComparing(false);
    setDirty(false);
    setError(null);
    history.replaceState(null, "", `?variant=${encodeURIComponent(variant.id)}`);
  }

  function change(data, durableData = active.data) {
    latest.current = data;
    setDirty(JSON.stringify(data) !== JSON.stringify(durableData));
  }

  async function persist(action, data) {
    if (comparing || basisConflict || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const prior = active;
    try {
      const next = await loadDocument({
        action,
        id: prior.id,
        revision: prior.revision,
        basisToken: initialDocument.basisToken,
        data,
      });
      setSaved(next);
      if (action === "fork") {
        const fork = next.variants.at(-1);
        // A user can keep editing while a write is in flight. Leave the later
        // draft intact and leave the newly saved alternative in the picker.
        if (latest.current === data) select(fork);
      } else {
        change(latest.current, next.variants.find(item => item.id === prior.id).data);
      }
    } catch (failure) {
      setError(failure);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function downloadDraft() {
    const draft = {
      basis: initialDocument.basis,
      variantId: active.id,
      baseRevision: active.revision,
      data: latest.current,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2) + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `puck-draft-${active.id}-r${active.revision}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <nav aria-label="Saved region" className="region-bar">
        <label>
          Variant{" "}
          <select value={activeId} disabled={basisConflict || dirty || busy} onChange={event => select(saved.variants.find(item => item.id === event.target.value))}>
            {saved.variants.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <button disabled={basisConflict || comparing || busy} onClick={() => persist("fork", latest.current)}>
          {dirty ? "Save draft as alternative" : "Duplicate as alternative"}
        </button>
        <button disabled={busy} onClick={() => setComparing(!comparing)}>
          {comparing ? "Return to editing" : "Compare with initial region"}
        </button>
        {basisConflict
          ? <button type="button" onClick={downloadDraft}>Download draft</button>
          : <a href={renderAddress(activeId)} target="_blank" rel="noreferrer">Open saved render</a>}
        <output role="status">
          {basisConflict ? "Preparation changed · draft kept" : busy ? "Saving…" : dirty ? `Unsaved draft · saved revision ${active.revision}` : `Saved revision ${active.revision}`}
        </output>
      </nav>
      {error && <p className="region-error" role="alert">{error.message}</p>}
      <div hidden={comparing} inert={comparing ? "" : undefined}>
        <Puck
          key={activeId}
          config={config}
          data={active.data}
          dictionary={{ "header-publish": "Save" }}
          iframe={{ enabled: true, syncHostStyles: syncHostStyles ?? false }}
          plugins={plugins}
          viewports={viewports}
          onChange={change}
          onPublish={data => persist("save", data)}
        />
      </div>
      {comparing && (
        <section aria-label="Initial region comparison">
          <p className="region-bar">Initial region before variant edits</p>
          <Render config={config} data={saved.baseline} />
        </section>
      )}
    </>
  );
}

const root = createRoot(document.getElementById("root"));
loadDocument().then(saved => {
  root.render(<Editor initialDocument={saved} initialId={currentVariant(saved).id} />);
}).catch(error => {
  root.render(<p role="alert">{error.message}</p>);
});
