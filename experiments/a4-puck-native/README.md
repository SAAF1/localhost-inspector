# Puck native region, A4-N

This isolated host tests design changes to a declared editable React region. Puck owns canvas selection, the registered controls, and in-session Undo. The host owns the variant picker, draft status, and a local JSON document. Each variant has a generated ID and revision. The document binds the region to a clean application source tree, registration hash, Puck and schema versions, initial data hash, and scenario. The separate production entry loads the same registration and saved data through Puck's Render component.

## Run

Use Node 22.13 or newer. Install the exact host packages with npm ci from this directory. Install the subject's existing lockfile in its ordinary checkout. Point A4_PREPARATION to the absolute preparation JSON file and A4_STATE to a separate absolute directory for the case. Run npm run check, then npm run dev -- --port 54142. For a fresh built run using the same preparation and state, run npm run build, then npm run preview -- --port 54143.

Open http://127.0.0.1:54142/ for editing, or http://127.0.0.1:54143/render.html?variant=original for the built non-editor output. Press Ctrl-C in the owning terminal to stop the server. If started in the background, retain its PID and send that process kill -TERM PID. Both launchers bind only to loopback.

## Register a region

Supply a preparation outside the subject's tracked source. It declares source (directory, repository, revision), registration relative to the preparation JSON, integer schema, region scope, JSON scenario, and initial Puck initialData. The registration exports createRegistration(scenario), which returns config and optionally viewports, syncHostStyles, plugins, or an emotionKey for Puck's supplied iframe cache plugin. Put the actual application imports and necessary public providers in the registration. Match the subject and host React versions.

The host uses Puck and its released Emotion plugin 0.24.2, with the upstream [v0.24.2 release source](https://github.com/puckeditor/puck/tree/6dc663014285b9b4995c068a6222c6299fd657f4). The earlier source inspection used [aea29a7](https://github.com/puckeditor/puck/commit/aea29a71a228f1b9ddf828d7659733f6872c2548). Their core package manifests match byte for byte. The registry tarball metadata has no Git head. The lock pins the published tarball hashes independently. Editor host style mirroring defaults to off. Applications that use host root attributes or body-injected styles require explicit registration and verification of their relevant iframe conditions.

## Save, compare, reopen, and recover

Choose a registered component in the canvas and change a field. Select **Save** in Puck's header, then check the saved revision in the region bar. Duplicate the current document or save a draft as an alternative. Switching variants remounts Puck and starts fresh session history for that variant. Compare displays the initial region read-only and preserves the draft and history for that session. The variant URL reopens the chosen durable data.

One Puck field change is one native Undo step in the public test contract. Undo acts on the draft and needs an explicit Save to change the durable document. Reopening the editor restores the document and starts new session history.

An exclusive staging file protects the read/check/write sequence. A valid save flushes and atomically renames the new JSON. Save and duplicate require the original preparation and document identity. A same-document revision conflict retains the draft for saving as an alternative. If the preparation or document changed, both writes are refused. Use **Download draft** to recover the original basis, variant, revision, and full Puck data in JSON before opening the current preparation. Reconcile the exported data explicitly with its original registration. Older saved documents get a persistent identity on first open and keep all saved data and variant revisions. A failed filesystem write retains the last document and the live unsaved draft. An interrupted process can leave a staging file. After confirming all writers have stopped, inspect the durable document and move aside the leftover staging file before retrying.

Production adoption requires explicitly mounting the registration and Puck renderer in a chosen application region and supplying its saved document. Inspector journal completion, natural authored scope discovery, cross-session Undo, and automatic source/schema migration are outside this host's contract.
