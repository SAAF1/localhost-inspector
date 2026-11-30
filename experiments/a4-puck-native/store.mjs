import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

class StoreError extends Error {
  constructor(status, message, boundary) {
    super(message);
    this.status = status;
    this.boundary = boundary;
  }
}

export function openStore(directory, basis, initialData) {
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, "document.json");
  const staging = resolve(directory, "document.json.next");

  function read() {
    const document = JSON.parse(readFileSync(path, "utf8"));
    if (JSON.stringify(document.basis) !== JSON.stringify(basis)) {
      throw new StoreError(409, "This store belongs to another source, schema, or scenario. Open its original preparation.", "basis");
    }
    return document;
  }

  function update(change) {
    let descriptor;
    let renamed = false;
    try {
      // Hold the exclusive staging file before reading, so racing processes
      // cannot both check the same revision and then replace each other's work.
      descriptor = openSync(staging, "wx", 0o600);
      const result = change();
      if (!result) return read();
      writeFileSync(descriptor, JSON.stringify(result, null, 2) + "\n");
      fsyncSync(descriptor);
      renameSync(staging, path);
      renamed = true;
      return result;
    } catch (error) {
      if (error instanceof StoreError) throw error;
      throw new StoreError(503, `Save failed at the document store (${error.code ?? "unknown"}). Retry after checking the store.`, "store_write");
    } finally {
      if (descriptor !== undefined) {
        closeSync(descriptor);
        if (!renamed) unlinkSync(staging);
      }
    }
  }

  function existingDocument() {
    try { return read(); } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }

  if (!existingDocument()?.storeId) {
    update(() => {
      const existing = existingDocument();
      if (existing?.storeId) return null;
      return {
        ...(existing ?? {
          basis,
          baseline: initialData,
          variants: [{ id: "original", label: "Original", revision: 0, data: initialData }],
        }),
        storeId: randomUUID(),
      };
    });
  }

  function tokenFor(document) {
    return createHash("sha256").update(JSON.stringify([document.storeId, document.basis])).digest("hex");
  }

  function snapshot(document) {
    return { ...document, basisToken: tokenFor(document) };
  }

  function write({ action, id, revision, data, basisToken }) {
    if (!["save", "fork"].includes(action) || typeof id !== "string" ||
        !Number.isSafeInteger(revision) || revision < 0 || !data ||
        typeof data.root !== "object" || !data.root || !Array.isArray(data.content)) {
      throw new StoreError(400, "Invalid Puck document request.", "request");
    }
    const result = update(() => {
      const document = read();
      if (basisToken !== tokenFor(document)) {
        throw new StoreError(409, "This draft belongs to a different preparation or saved document. Download the draft before opening the current preparation.", "basis");
      }
      const variant = document.variants.find(item => item.id === id);
      if (!variant) throw new StoreError(404, "Variant does not exist.", "revision");
      if (revision > variant.revision || (action === "save" && revision !== variant.revision)) {
        throw new StoreError(409, `This draft started at revision ${revision}. Saved revision ${variant.revision} is newer. Save the draft as an alternative to keep both.`, "revision");
      }
      if (action === "save") {
        variant.data = data;
        variant.revision++;
      } else {
        document.variants.push({
          id: randomUUID(),
          label: `Alternative ${document.variants.length}`,
          revision: 1,
          fork: { id, revision },
          data,
        });
      }
      return document;
    });
    return snapshot(result);
  }

  return { read: () => snapshot(read()), write };
}

export function documentMiddleware(store) {
  return async (request, response, next) => {
    if (request.url !== "/api/document") return next();
    const send = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify(body));
    };
    try {
      if (request.method === "GET") return send(200, store.read());
      if (request.method !== "POST" || request.headers.origin !== `http://${request.headers.host}` ||
          request.headers["content-type"] !== "application/json") {
        return send(405, { error: "Use this host's editor to save." });
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of request) {
        length += chunk.length;
        if (length > 1024 * 1024) return send(413, { error: "Document exceeds 1 MB." });
        chunks.push(chunk);
      }
      let changes;
      try { changes = JSON.parse(Buffer.concat(chunks)); } catch {
        return send(400, { error: "Invalid JSON." });
      }
      return send(200, store.write(changes ?? {}));
    } catch (error) {
      return send(error.status ?? 500, {
        error: error.status ? error.message : "Could not open the saved document.",
        boundary: error.boundary,
      });
    }
  };
}
