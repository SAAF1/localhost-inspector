import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const revision = "0d963ec24f550eb86d0947f8d4a6f1443267b057";
const tree = "9ad3c5781a388d87b9fa1f89de10720ec775753b";
const lock = "c793e2893337dfb24f5534d8a8cf86ef5c5abf375c2b7bb688e56fa66600b4c1";
const theme = process.argv[3] ?? "light";
if (!process.argv[2] || !["light", "dark"].includes(theme)) {
  throw new Error("Usage: node prepare.mjs /absolute/drawdb-checkout [light|dark]");
}
const subject = realpathSync(process.argv[2]);
const git = (...args) => execFileSync("git", ["-C", subject, ...args], { encoding: "utf8" }).trim();
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
if (git("rev-parse", "HEAD") !== revision || git("rev-parse", "HEAD^{tree}") !== tree ||
    git("status", "--porcelain") || digest(resolve(subject, "package-lock.json")) !== lock) {
  throw new Error("The public smoke requires the pinned clean DrawDB checkout.");
}

const subjectDist = resolve(subject, "dist");
const index = readFileSync(resolve(subjectDist, "index.html"), "utf8");
const css = index.match(/<link rel="stylesheet"[^>]* href="\/(assets\/[^"]+\.css)"/)?.[1];
if (!css) throw new Error("Run the ordinary DrawDB Vite production build first.");

const output = resolve(import.meta.dirname, ".prepared", theme);
mkdirSync(output, { recursive: true });
try {
  symlinkSync(subject, resolve(output, "drawdb"), "dir");
} catch (error) {
  if (error.code !== "EEXIST" || realpathSync(resolve(output, "drawdb")) !== subject) throw error;
}
const stylesheet = resolve(subjectDist, css);
copyFileSync(stylesheet, resolve(output, "drawdb.css"));
copyFileSync(resolve(import.meta.dirname, "registration.jsx"), resolve(output, "registration.jsx"));

const table = (id, tableIndex) => ({ type: "CanvasTable", props: { id, tableIndex, name: "", color: "", collapsed: false } });
const preparation = {
  source: { directory: subject, repository: "https://github.com/drawdb-io/drawdb", revision },
  registration: "registration.jsx",
  schema: 1,
  scope: "DrawDB template-derived diagram inspection region",
  scenario: { sourceTemplate: "E-commerce schema", theme, stylesheet: digest(stylesheet), layout: "read-only" },
  initialData: { root: { props: {} }, content: [
    { type: "DrawDbSettings", props: {
      id: "settings",
      showDataTypes: true,
      content: [
        { type: "TemplateThumbnail", props: { id: "thumbnail", zoom: 0.3 } },
        table("table-one", 0),
        table("table-two", 1),
      ],
    } },
  ] },
};
const path = resolve(output, "preparation.json");
writeFileSync(path, JSON.stringify(preparation, null, 2) + "\n");
console.log(path);
