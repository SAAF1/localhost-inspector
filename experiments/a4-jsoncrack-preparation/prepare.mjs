import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const repository = "https://github.com/AykutSarac/jsoncrack.com";
const revision = "c30e379df2c35af5f7d6e81476acf329d3980598";
const tree = "88b05e8853ad6b043b14c630b06bc9b581384636";
const lock = "af5871f7a2e77bfd5128fbe58fb86b418f792027ffdc1e1392549756caff7935";
const theme = process.argv[3] ?? "dark";
if (!process.argv[2] || !["light", "dark"].includes(theme)) {
  throw new Error("Usage: node prepare.mjs /absolute/jsoncrack-checkout [dark|light]");
}

const subject = realpathSync(process.argv[2]);
const git = (...args) => execFileSync("git", ["-C", subject, ...args], { encoding: "utf8" }).trim();
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
if (git("rev-parse", "HEAD") !== revision || git("rev-parse", "HEAD^{tree}") !== tree ||
    git("status", "--porcelain") || digest(resolve(subject, "pnpm-lock.yaml")) !== lock) {
  throw new Error("The public smoke requires the clean pinned JSON Crack checkout and lockfile.");
}

const web = resolve(subject, "apps/www");
const target = resolve(web, ".next", `a4-native-${theme}`);
const sourceRegistration = resolve(import.meta.dirname, "registration.jsx");
const builtGraph = resolve(subject, "packages/jsoncrack-react/dist");
const assets = Object.fromEntries(["cursor.svg", "open-in-todiagram.svg"].map(name => [
  name, digest(resolve(web, "public/assets", name)),
]));
const common = {
  theme,
  dataset: "upstream included editor example",
  css: digest(resolve(builtGraph, "index.css")),
  graphBundle: digest(resolve(builtGraph, "index.js")),
  registration: digest(sourceRegistration),
  assets,
};

mkdirSync(target, { recursive: true });
copyFileSync(sourceRegistration, resolve(target, "registration.jsx"));
const entry = `import mantineCss from "@mantine/core/styles.css?url";
import graphCss from "jsoncrack-react/style.css?url";
import { createConfig } from "./registration.jsx";

export function createRegistration(scenario) {
  return {
    config: createConfig(scenario, [mantineCss, graphCss]),
    syncHostStyles: false,
    viewports: [
      { label: "Desktop 1280 × 900", width: 1280, height: 900, icon: "Monitor" },
      { label: "Tablet 768 × 900", width: 768, height: 900, icon: "Tablet" },
    ],
  };
}
`;
writeFileSync(resolve(target, "entry.jsx"), entry);
const example = JSON.parse(readFileSync(resolve(web, "src/data/example.json"), "utf8"));
const graphDefaults = { layoutDirection: "RIGHT", trackpadZoom: false, showGrid: true };
const panel = (name, height, type, props = {}) => ({
  type: "Panel", props: { id: `Panel-${name}`, height, padding: 0, content: [{ type, props: { id: `${type}-${name}`, ...props } }] },
});
const preparation = {
  source: { directory: subject, repository, revision },
  registration: "entry.jsx",
  schema: 1,
  scope: "Declared JSON Crack graph and tree design region",
  scenario: common,
  initialData: {
    root: { props: {} },
    content: [
      { type: "ThemeToggle", props: { id: "ThemeToggle-app" } },
      { type: "EditorBar", props: { id: "EditorBar-app" } },
      panel("library-graph", 560, "LibraryGraph", { ...graphDefaults, theme: "inherit", showControls: true, centerOnLayout: true, json: JSON.stringify(example, null, 2), showAppOverlays: true }),
      panel("tree", 240, "TreeView"),
    ],
  },
};
const path = resolve(target, "preparation.json");
writeFileSync(path, JSON.stringify(preparation, null, 2) + "\n");
console.log(path);
