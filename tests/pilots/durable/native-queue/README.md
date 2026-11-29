# Installed native-record pilot

This disposable React/Vite fixture carries forward the Build and Review queue used in the durable pilot. The direct native `article` is returned by the actual `items.map`. Both ordinary records use identical CSS and different React keys.

The reviewed fixture map opts in one physical property, top padding, at the exact native opening. The project-local adapter decodes the queue's source identity to the existing React key. The app itself does not import the adapter. The **Use legacy reference** action changes only the Build record's source identity to a value that still decodes but disagrees with its unchanged React key. It keeps both records and normal app actions real and checks that a saved preview no longer applies until the matching source identity returns.

From the Inspector root, with Node 22.13+, a matching Playwright Chromium, Linux `lsof` at `/usr/bin/lsof`, and a host that can run Chromium's sandbox:

```sh
npm ci
npx playwright install --with-deps chromium
npm run build
npm ci --prefix tests/pilots/durable/native-queue
node tests/pilots/durable/native-queue-installed.mjs /tmp/inspector-native-queue-evidence
```

The script creates an isolated ordinary Git working copy, runs the public Studio with its explicit opt-in map, pairs the built extension, and uses the installed controls. It verifies a separately authored conditional source change through ordinary Vite in a fresh browser. It retains stage observations and screenshots. The three Studio servers, helper, ordinary Vite servers, profiles, and pairing state are temporary.
