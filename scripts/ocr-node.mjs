/* global console, process, Buffer, fetch */
// Run the plugin's Mistral OCR conversion path under plain Node (no Zotero).
//
//   npm run ocr -- <path-to-pdf>
//
// The API key is read from MISTRAL_API_KEY or .scaffold/e2e-api-key.txt
// (gitignored, never committed). The PDF is copied to .scaffold/ocr-out/
// first so the generated .md/images land there, not next to your original.
// src/modules/ocr.ts is bundled with esbuild and executed against the
// Zotero stubs below, so this exercises the real conversion code.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pdfArg = process.argv[2];
if (!pdfArg) {
  console.error("usage: npm run ocr -- <pdf>");
  process.exit(1);
}
const pdfPath = path.resolve(pdfArg);
if (!fs.existsSync(pdfPath)) {
  console.error(`not found: ${pdfPath}`);
  process.exit(1);
}

const keyFromEnv = process.env.MISTRAL_API_KEY;
const keyFile = path.join(root, ".scaffold/e2e-api-key.txt");
const apiKey =
  keyFromEnv ||
  (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, "utf8").trim() : "");
if (!apiKey) {
  console.error(
    "no API key: set MISTRAL_API_KEY or write .scaffold/e2e-api-key.txt",
  );
  process.exit(1);
}

// ---- Bundle the real plugin module -------------------------------------
// Stub the SDK's optional peer deps (same as zotero-plugin.config.ts).
const stubOptionalPeers = {
  name: "stub-optional-peers",
  setup(b) {
    const optional =
      /^(@opentelemetry\/|@livekit\/|@azure\/|@google-cloud\/|@msgpack\/|@hpcc-js\/)/;
    b.onResolve({ filter: optional }, (args) => ({
      path: args.path,
      namespace: "optional-peer-stub",
    }));
    b.onLoad({ filter: /.*/, namespace: "optional-peer-stub" }, () => ({
      contents: "module.exports = new Proxy({}, { get: () => () => {} });",
      loader: "js",
    }));
  },
};
await build({
  entryPoints: [path.join(root, "src/modules/ocr.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: path.join(root, ".scaffold/ocr-bundle.mjs"),
  logLevel: "warning",
  plugins: [stubOptionalPeers],
});

// ---- Minimal Zotero stubs ----------------------------------------------
const prefs = {
  apiKey,
  apiUrl: process.env.MISTRAL_API_URL || "",
  model: "mistral-ocr-latest",
  maxPages: 50,
  maxFileSizeMB: 100,
  includeImages: true,
  excludeHeadersFooters: true,
  excludeMetadata: process.env.EXCLUDE_METADATA === "1",
  tableFormat: "markdown",
  tablesToFile: process.env.TABLES_TO_FILE === "1",
  pages: "",
};

globalThis.Zotero = {
  Prefs: {
    get: (k) => prefs[String(k).replace("extensions.zotero.zoteroocr.", "")],
    set: () => {},
  },
  HTTP: {
    // Mirrors Zotero.HTTP.request(method, url, options) -> xhr-like object.
    request: async (method, url, options = {}) => {
      const headers = { ...(options.headers || {}) };
      const res = await fetch(url, {
        method,
        headers,
        body: options.body,
      });
      const text = await res.text();
      let response = null;
      try {
        response = JSON.parse(text);
      } catch {
        // not JSON; response stays null and responseText carries the body
      }
      return {
        status: res.status,
        response,
        responseText: text,
        getAllResponseHeaders: () =>
          "content-type: application/json\r\ncontent-length: " + text.length,
      };
    },
  },
  File: {
    pathToFile: (p) => ({
      path: p,
      leafName: path.basename(p),
      exists: () => fs.existsSync(p),
      get fileSize() {
        return fs.statSync(p).size;
      },
      parent: { path: path.dirname(p) },
      create: () => fs.mkdirSync(p, { recursive: true }),
    }),
    getContentsAsync: async (p) => new Uint8Array(fs.readFileSync(p)),
    putContentsAsync: async (p, data) => {
      fs.writeFileSync(p, typeof data === "string" ? data : Buffer.from(data));
    },
  },
  getMainWindow: () => ({
    confirm: (msg) => {
      console.log("[confirm]", String(msg).split("\n")[0]);
      return true;
    },
    alert: (m) => console.error("[alert]", m),
  }),
  Items: { get: () => false },
  Attachments: {
    linkFromFile: async (opts) => {
      console.log("[linkFromFile]", JSON.stringify(opts));
      return { id: 1, setField: () => true, saveTx: async () => 1 };
    },
  },
  debug: () => {},
};
globalThis.ztoolkit = { log: (...a) => console.log("[ztoolkit]", ...a) };
globalThis.ChromeUtils = {
  importESModule: () => ({
    IOUtils: {
      writeAtomic: async (p, data) => {
        fs.writeFileSync(p, Buffer.from(data));
      },
    },
  }),
};
globalThis.Cc = new Proxy(
  {},
  {
    get: () => () => ({
      createInstance: () => ({
        init: () => {},
        setOutputStream: () => {},
        writeBytes: () => {},
        close: () => {},
      }),
    }),
  },
);
globalThis.Ci = new Proxy({}, { get: () => ({}) });
// Set FORCE_ZOTERO_FETCHER=1 to exercise the plugin's Zotero.HTTP-based
// fetcher path (the one used inside the Zotero sandbox) under Node.
if (process.env.FORCE_ZOTERO_FETCHER === "1") {
  globalThis.__forceZoteroFetcher = true;
}
globalThis.addon = { data: { config: { addonName: "Mistral OCR" } } };
globalThis.Components = { interfaces: { nsIFile: { DIRECTORY_TYPE: 1 } } };

// ---- Run the real conversion -------------------------------------------
const outDir = path.join(root, ".scaffold/ocr-out");
fs.mkdirSync(outDir, { recursive: true });
const workPdf = path.join(outDir, path.basename(pdfPath));
fs.copyFileSync(pdfPath, workPdf);

const { convertAttachment } = await import(
  path.join(root, ".scaffold/ocr-bundle.mjs")
);

const attachment = {
  id: 1,
  parentItemID: false,
  isAttachment: () => true,
  isPDFAttachment: () => true,
  getFilePathAsync: async () => workPdf,
  getField: (f) => (f === "title" ? path.basename(workPdf) : ""),
};

const result = await convertAttachment(attachment, (text, progress) =>
  console.log(`[${progress}%] ${text}`),
);
console.log("RESULT", JSON.stringify(result, null, 2));
const md = fs.readFileSync(result.mdPath, "utf8");
console.log("--- md head ---");
console.log(md.slice(0, 1200));
