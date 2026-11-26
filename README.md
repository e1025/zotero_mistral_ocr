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
3. Extracts embedded figures (when enabled) into `<pdfname>_images/` and
   rewrites the image links to relative paths.
4. Writes `<pdfname>.md` **next to the PDF file** and registers it in Zotero
   as a linked child attachment (`text/markdown`).

Before running on large files it asks for confirmation (page count / file
size guardrails), because OCR 4.1 is billed per input token (~$4–5 per M
tokens).

## Install

Download the latest `mistral-ocr.xpi` from
[Releases](https://github.com/diode/zotero_ocr/releases) and install it via
Zotero → Tools → Add-ons → Install Add-on From File. Then open
Zotero → Settings → Mistral OCR and paste your API key from
[console.mistral.ai](https://console.mistral.ai).

## Preferences

| Preference | Default | Description |
|---|---|---|
| `apiKey` | — | Mistral API key (stored in Zotero prefs) |
| `model` | `mistral-ocr-latest` | OCR model id |
| `maxPages` | 50 | Confirm before converting more pages |
| `maxFileSizeMB` | 100 | Confirm before converting larger files |
| `includeImages` | true | Extract figures into an images folder |
| `tableFormat` | `markdown` | `markdown` or `html` tables |
| `pages` | empty | Optional 0-based page selection, e.g. `0-9` |

## Development

Built on [zotero-plugin-template](https://github.com/windingwind/zotero-plugin-template)
(TypeScript + `zotero-plugin-scaffold` + `zotero-plugin-toolkit`).

Requirements: Node.js >= 20.12, npm.

```bash
npm install
# copy .env.example to .env and set ZOTERO_PLUGIN_ZOTERO_BIN_PATH and
# ZOTERO_PLUGIN_PROFILE_PATH to a dedicated dev profile
npm start          # serve with hot reload against the dev profile
npm run build      # production build -> .scaffold/build/mistral-ocr.xpi
npm test           # run tests inside Zotero (needs a display)
npm run release    # bump version, tag, publish GitHub release (update.json)
```

Pure-function tests (markdown assembly, multipart body, base64, page-count
heuristic) can also run under plain Node:

```bash
./node_modules/.bin/esbuild test/markdown.test.ts --bundle --platform=node \
  --format=cjs --outfile=.scaffold/markdown.test.cjs && node test/run-node.cjs
```

## How it works

```
PDF attachment (getFilePathAsync)
  → guardrails (page count / size vs prefs, confirm dialog)
  → <= 15 MB: document_url = data:application/pdf;base64,...   (single call)
    > 15 MB: POST /v1/files (multipart, purpose=ocr) → file_id → POST /v1/ocr → DELETE file
  → POST /v1/ocr { model, document, include_image_base64, table_format, pages? }
  → assemble pages[].markdown + frontmatter, extract pages[].images[]
  → write <pdf>.md and <pdf>_images/ next to the PDF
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
