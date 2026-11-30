import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { documentMiddleware, openStore } from "./store.mjs";

const root = import.meta.dirname;
const puck = JSON.parse(readFileSync(new URL("./node_modules/@puckeditor/core/package.json", import.meta.url))).version;

function preparation() {
  if (!process.env.A4_PREPARATION || !process.env.A4_STATE) {
    throw new Error("Set A4_PREPARATION to the preparation JSON and A4_STATE to a separate case directory.");
  }
  const file = realpathSync(process.env.A4_PREPARATION);
  const { source, registration, schema, scope, scenario, initialData } = JSON.parse(readFileSync(file, "utf8"));
  const subject = realpathSync(source.directory);
  const git = (...args) => execFileSync("git", ["-C", subject, ...args], { encoding: "utf8" }).trim();
  const revision = git("rev-parse", "HEAD");
  if (git("rev-parse", "--show-toplevel") !== subject || revision !== source.revision || git("status", "--porcelain")) {
    throw new Error("The preparation requires its declared clean subject checkout.");
  }
  if (!Number.isSafeInteger(schema) || !scope || !scenario || !Array.isArray(initialData?.content)) {
    throw new Error("The preparation must declare a schema, scope, scenario, and initial Puck data.");
  }
  const entry = realpathSync(resolve(dirname(file), registration));
  return {
    subject,
    entry,
    initialData,
    basis: {
      source: { repository: source.repository, revision, tree: git("rev-parse", "HEAD^{tree}") },
      schema,
      registration: createHash("sha256").update(readFileSync(entry)).digest("hex"),
      seed: createHash("sha256").update(JSON.stringify(initialData)).digest("hex"),
      puck,
      scope,
      scenario,
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const { subject, entry, basis, initialData } = preparation();
  const serveDocument = server => {
    const store = openStore(process.env.A4_STATE, basis, initialData);
    server.middlewares.use(documentMiddleware(store));
  };
  const builtBasis = resolve(root, "dist/native-basis.json");
  if (isPreview && readFileSync(builtBasis, "utf8") !== JSON.stringify(basis)) {
    throw new Error("Build the native renderer with this preparation before starting preview.");
  }

  return {
    plugins: [
      react(),
      {
        name: "a4-document",
        configureServer: serveDocument,
        configurePreviewServer: serveDocument,
        generateBundle() {
          if (command === "build") {
            this.emitFile({ type: "asset", fileName: "native-basis.json", source: JSON.stringify(basis) });
          }
        },
      },
    ],
    resolve: {
      alias: { "a4-registration": entry },
      dedupe: ["react", "react-dom", "@emotion/react"],
    },
    server: { fs: { allow: [root, subject, dirname(entry)] } },
    build: { rollupOptions: { input: { editor: resolve(root, "index.html"), render: resolve(root, "render.html") } } },
  };
});
