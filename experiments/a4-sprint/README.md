# Public Sprint Planner development region

The ordinary source is [Sprint Planner at 30a4551194bee02a735d12a72953a836068e2e8c](https://github.com/limyaoqi/psw-2025-2-sprint-planner/tree/30a4551194bee02a735d12a72953a836068e2e8c). Use its own lockfile and ordinary Vite entry. No files in that checkout are changed.

Run the ordinary app on http://127.0.0.1:54141/ using npm run dev -- --host 127.0.0.1 --port 54141 --strictPort. From the Inspector root, use the separate preparation and state:

```sh
node experiments/a4-sprint/prepare.mjs /absolute/path/to/sprint /new/preparation/directory http://127.0.0.1:54141
export A4_PREPARATION=/new/preparation/directory/preparation.json
export A4_STATE=/new/state/directory
npm --prefix experiments/a4-puck-native run dev -- --port 54142
```

The preparation copies one registration module outside the app and symlinks the app's source and installed dependencies. The registration imports Sprint's PageTitle, SurfaceCard wrapper, Dashboard Page and Actions styles, ToastProvider, and gradient tokens. It uses the MUI Button and React Router Link that Dashboard already uses. The registration mirrors the app's inline theme setup because importing its entry mounts the whole app. Sprint has no theme root attribute in this state. CssBaseline and component styles are generated in the iframe using Puck's released Emotion plugin. The native harness omits Sprint's external Google Fonts stylesheet. It records actual font loading and CSS values in the browser receipt.

## Public native relationship map

| Ordinary application | Declared Puck region |
| --- | --- |
| Dashboard's active-sprint branch chooses Review and Daily Check-in with localStorage-owned state. | A frozen active scenario displays both in a SurfaceCard slot. The native region owns their composition. |
| Review is an outlined MUI Button rendering a Router Link to /sprint/review. | ReviewLink-sprint exposes the real variant prop with outlined, contained, and text options. Both renders retain an anchor. |
| Daily Check-in is a separately authored contained Link. | CheckInLink-daily is independent and stays contained. |
| Dashboard's title and card come from the existing PageTitle and SurfaceCard modules. | The title registers the real component with title/subtitle fields. The card registers the real wrapper with an explicit editable slot. |
| The app owns ordinary page links and Review behavior. | The production runtime links into the unmodified ordinary app. The Puck canvas intercepts canvas clicks for selection. |

Frozen public native case **N-D05** samples the genuine MUI input in a new declared region. The public baseline value is outlined, V1 is contained, and V2 is text. Check-in is the protected peer. **N-D08** duplicates the saved document, edits the duplicate, and checks isolation and saved production rendering. Compare displays the initial composition. The Undo companion clicks one native Undo after both changes, expects contained in the draft, then saves explicitly. The probes use a separate artifact, occupy the actual exclusive filesystem stage before a valid Save, and use two UI writers from different revisions. Original D05/D08 outcomes and independent transfer are separate evidence.

The historical S04 source owner hit a capability gap as reported in the public audit. B1's commitButtonSize and native button registration recognize Size on a specific native button. commitPrepared and commitAuthoredUse expose qualified CSS/authored-use operations. The Dashboard owner needs a qualified MUI Link Variant executor, render acknowledgment, durable restoration, and source handoff. That bridge exceeds the funded scope.

[adoption.patch](adoption.patch) shows how the production region would need to change. The harness keeps the registration outside the ordinary source. Puck uses its own document and history while the app owns the components and their behavior.

The basis recovery trial keeps two editors open against the original public scenario with a true acknowledged revision. A fresh built host on the same origin then serves a new scenario and saved document with the same variant ID and revision. The old editors attempt Save and Save draft as alternative separately. Both must be refused without changing either saved document. The old draft must download with its original context and data, and a valid edit from the fresh editor must still save.
