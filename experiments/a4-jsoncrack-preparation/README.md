# A4-NATIVE application preparation for JSON Crack

This branch prepares a declared graph-and-tree design region for the unchanged Puck host at `c97b04a6bf1e918f4a0353081eb98311d436188e`. The ordinary comparator is the original application at `c30e379df2c35af5f7d6e81476acf329d3980598`, tree `88b05e8853ad6b043b14c630b06bc9b581384636`.

## Reproduce

Use a fresh detached checkout of the subject. Verify the tree and lock against the output from `prepare.mjs`. Build using Node 24.22.3, Corepack and pnpm 10.20.0.

```bash
git clone --depth=1 --no-tags https://github.com/AykutSarac/jsoncrack.com.git /absolute/subject
git -C /absolute/subject checkout --detach c30e379df2c35af5f7d6e81476acf329d3980598
pnpm -C /absolute/subject --filter www... install --frozen-lockfile
pnpm -C /absolute/subject build:www --env-mode=loose
```

Start clean. If Next generates a tracked change to `apps/www/next-env.d.ts`, save its diff and digest before restoring exactly that generated file. `prepare.mjs` rejects a dirty checkout. Keep user-authored changes intact.

Install the frozen host with `npm ci --prefix experiments/a4-puck-native`. Run the branch workflow to reproduce the public evidence, or use the commands below from the Inspector checkout. Choose a fresh absolute state directory per case, and use a fresh browser profile per independent entry. The native Puck editor at `/` and renderer at `/render.html?variant=original` share the same built registration and the same chosen state directory. A state from a separate theme preparation requires its own build and state directory.

```bash
export A4_PREPARATION=$(node experiments/a4-jsoncrack-preparation/prepare.mjs /absolute/subject dark)
export A4_STATE=/absolute/disposable-case-state
npm run check --prefix experiments/a4-puck-native
npm run build --prefix experiments/a4-puck-native
cp /absolute/subject/apps/www/public/assets/{cursor,open-in-todiagram}.svg experiments/a4-puck-native/dist/assets/
npm run preview --prefix experiments/a4-puck-native -- --port 55261
```

For the ordinary comparator run `node experiments/a4-jsoncrack-preparation/serve-export.mjs /absolute/subject/apps/www/out 55260` and open `http://127.0.0.1:55260/editor`. The export server supports the app's extensionless routes. Use a separate terminal for each foreground command and stop with Ctrl-C. For background services start the owning Node executable directly and retain its PID, then use `kill -TERM PID`, wait, and verify the listener has closed. The smoke script owns and closes its servers serially, using ports 55260, 55261 and 55262.

## Registration inventory

| Puck item | Actual implementation | Inputs and ownership |
| --- | --- | --- |
| Editor panel | Mantine `Box` with a Puck slot | Height and padding map to Box props and alter its child viewport. The inserted Box is an adoption wrapper. |
| Reusable JSON Crack graph | Public `JSONCrack` from the upstream workspace package | `json`, `theme`, `layoutDirection`, `trackpadZoom`, `showGrid`, `showControls`, and `centerOnLayout` map to the public package props. “Follow app” resolves through the declared region's theme context. This is the exact library graph used by the ordinary app GraphView. The wrapper can mount its real SecureInfo and OpenInToDiagram overlays. |
| App JSON tree | `apps/www/src/features/editor/views/TreeView` | The component reads the application's `useJson` store and uses the actual styled theme. Its store is initialized with the ordinary included example. |
| App editor bar and theme toggle | `BottomBar` and `ThemeToggle` | Available real chrome. Their config-store events are runtime interactions. The full Next editor shell, file import, app modals and text editor remain on the ordinary route. |

The injected React providers use the actual application styled theme constants, Mantine and styled-components. The generated Vite entry links the released Mantine and graph styles in the owning document, targets the document's head for styled-components, and routes applicable Mantine portals to that document. `inline` and `puck.dragRef` use Puck's existing configuration seam to attach selection to the sizing elements for panels and graphs. The ordinary export uses React 19.3.0. The frozen host resolves React 18.3.1 for React and React DOM via its existing dedupe setting. The graph package declares support for React 18 and later. Maintain this difference in any interpretation of parity.

App-specific runtime preferences live in the real application store and are scoped to a browser profile/origin. The preparation initializes the selected scenario theme when its region mounts. Preferences changed by the real app theme toggle are runtime interactions. Puck serializes only declared design fields and panel structure. The graph starts with the ordinary sample. Text entered in its declared `json` prop supplies design data only to that graph node. The full app GraphView dock remains on the ordinary route. GraphView imports the app modal barrel, which pulls in ESM WebAssembly that the frozen Vite build rejected on the first attempt.

The review-only adoption script takes the saved native document and stages a separate `/native-graph` Next route consuming a static saved snapshot through Puck's real production `Render`. It adds an exact package pin, pnpm lock changes, the registration and integration glue. It writes and checks an applyable patch against the untouched subject checkout. Mounting the registration and Puck data is an adoption requirement. The stock `/editor` build and its ordinary session remain independent from this snapshot.
