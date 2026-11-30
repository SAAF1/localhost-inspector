import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [sourceDirectory, preparationDirectory, appUrl] = process.argv.slice(2);
if (!sourceDirectory || !preparationDirectory || !appUrl) {
  throw new Error("Usage: node prepare.mjs ORDINARY_APP PREPARATION_DIRECTORY ORDINARY_APP_URL");
}
const source = realpathSync(sourceDirectory);
const output = resolve(preparationDirectory);
mkdirSync(output);
for (const folder of ["src", "node_modules"]) {
  symlinkSync(realpathSync(resolve(source, folder)), resolve(output, folder), "dir");
}
copyFileSync(new URL("./registration.jsx", import.meta.url), resolve(output, "registration.jsx"));
const initialData = JSON.parse(readFileSync(new URL("./initial.json", import.meta.url)));
writeFileSync(resolve(output, "preparation.json"), JSON.stringify({
  source: {
    directory: source,
    repository: "https://github.com/limyaoqi/psw-2025-2-sprint-planner",
    revision: "30a4551194bee02a735d12a72953a836068e2e8c",
  },
  registration: "./registration.jsx",
  schema: 1,
  scope: "dashboard-active-sprint-actions",
  scenario: { appUrl: new URL(appUrl).origin, sprintName: "Release Sprint", theme: "Sprint dark" },
  initialData,
}, null, 2) + "\n");
