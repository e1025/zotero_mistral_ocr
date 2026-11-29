# Mistral OCR for Zotero

A Zotero 7/8 plugin that converts PDF attachments to Markdown using
[Mistral OCR](https://docs.mistral.ai/models/ocr-4-1) (`mistral-ocr-latest`,
currently OCR 4.1).

## What it does

Right-click a PDF attachment in the library and choose
**Convert PDF to Markdown (Mistral OCR)**. The plugin:

1. Sends the local PDF to `POST https://api.mistral.ai/v1/ocr`
   (small files inline as a base64 data URI; larger files via
   `POST /v1/files` with `purpose=ocr`, deleted again after the run).
2. Assembles the per-page `markdown` into one document, prepends a YAML
   frontmatter block with the Zotero item metadata (title, authors, date,
   DOI, URL, source file, model, page count).
3. Extracts embedded figures (when enabled) into `md_images/` and
   rewrites the image links to relative paths.
4. Writes `<pdfname>.md` **next to the PDF file** and registers it in Zotero
   as a linked child attachment (`text/markdown`).

Before running on large files it asks for confirmation (page count / file
size guardrails), because OCR 4.1 is billed per input token (~$4–5 per M
tokens).

## Install

Download the latest `mistral-ocr.xpi` from
[Releases](https://github.com/e1025/zotero_mistral_ocr/releases/latest) and install it via
Zotero → Tools → Add-ons → Install Add-on From File. Then open
Zotero → Settings → Mistral OCR and paste your API key from
[console.mistral.ai](https://console.mistral.ai).

## Preferences

| Preference              | Default              | Description                                                                         |
| ----------------------- | -------------------- | ----------------------------------------------------------------------------------- |
| `apiKey`                | —                    | Mistral API key (stored in Zotero prefs)                                            |
| `apiUrl`                | empty                | API base URL override (default `https://api.mistral.ai`; e.g. EU endpoint or proxy) |
| `model`                 | `mistral-ocr-latest` | OCR model id                                                                        |
| `maxPages`              | 50                   | Confirm before converting more pages                                                |
| `maxFileSizeMB`         | 100                  | Confirm before converting larger files                                              |
| `includeImages`         | true                 | Extract figures into an images folder                                               |
| `excludeHeadersFooters` | true                 | Pull page headers/footers out of the Markdown (`extract_header`/`extract_footer`)   |
| `tableFormat`           | `markdown`           | `markdown` or `html` tables                                                         |
| `tablesToFile`          | false                | Write tables to `md_tables/` and link them instead of inlining them in the .md      |
| `excludeMetadata`       | false                | Skip the YAML frontmatter — the .md starts directly with the OCR content            |
| `pages`                 | empty                | Optional 0-based page selection, e.g. `0-9`                                         |

## Development

Built on [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template)
(TypeScript + `zotero-plugin-scaffold` + `zotero-plugin-toolkit`).

Requirements: npm. The npm scripts preload `scripts/node18-compat/`, so the
installed Node 18 works too; on Node >= 20.12 that preload is a no-op.

```bash
npm install
# copy .env.example to .env and set ZOTERO_PLUGIN_ZOTERO_BIN_PATH and
# ZOTERO_PLUGIN_PROFILE_PATH to a dedicated dev profile
npm start          # serve with hot reload against the dev profile
npm run build      # production build -> .scaffold/build/mistral-ocr.xpi
npm test           # run tests inside Zotero (needs a display; closes Zotero when done)
npm run release    # bump version, tag, publish GitHub release (update.json)
```

Test the real Mistral OCR path without starting Zotero (runs the plugin's
`src/modules/ocr.ts` under Node against stubs; output goes to
`.scaffold/ocr-out/`):

```bash
# key from MISTRAL_API_KEY or .scaffold/e2e-api-key.txt (gitignored — never commit it)
npm run ocr -- "path/to/paper.pdf"
```

Pure-function tests (markdown assembly, multipart body, base64, page-count
heuristic, image-link rewriting) run under plain Node:

```bash
./node_modules/.bin/esbuild test/markdown.test.ts --bundle --platform=node \
  --format=cjs --outfile=.scaffold/markdown.test.cjs && node test/run-node.cjs
```

`npm test` also runs an end-to-end test inside Zotero
(`test/e2e.ocr.test.ts`): it converts the PDF in the repo root via the live
API and checks the generated `.md` + child attachment. It needs the API key
in `.scaffold/e2e-api-key.txt` (mode 0600, gitignored) and skips otherwise.
**Never commit the key — rotate it at console.mistral.ai if it was shared.**

## How it works

```
PDF attachment (getFilePathAsync)
  → guardrails (page count / size vs prefs, confirm dialog)
  → <= 15 MB: document_url = data:application/pdf;base64,...   (single call)
    > 15 MB: files.upload (purpose=ocr) → file_id → ocr.process → files.delete
  → ocr.process({ model, document, includeImageBase64, tableFormat, extractHeader,
                   extractFooter, pages? }) via the @mistralai/mistralai SDK
  → assemble pages[].markdown + frontmatter; inline pages[].tables[] into the
    markdown (placeholder links replaced), extract pages[].images[]
  → write <pdf>.md and md_images/ next to the PDF
  → Zotero.Attachments.linkFromFile() as child attachment
```

Source layout:

```
addon/                  static assets: manifest, bootstrap.js, prefs, locales, preferences.xhtml
src/hooks.ts            plugin lifecycle (startup, main window, shutdown)
src/modules/menu.ts     item context menu registration (visible for PDF attachments)
src/modules/ocr.ts      Mistral API client + conversion flow
src/utils/markdown.ts   pure helpers (unit-tested): OCR response assembly, multipart, base64
src/utils/prefs.ts      typed Zotero pref access
test/                   mocha tests (run inside Zotero via `npm test`)
```

## License

AGPL-3.0-or-later
