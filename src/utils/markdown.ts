/**
 * Pure helpers for the Mistral OCR pipeline: request/response shaping,
 * multipart body building, base64 conversion and Markdown assembly.
 * No Zotero globals are used here so the functions are unit-testable.
 */

export interface OcrImage {
  /** Image id as returned by the SDK (`id`); may be absent in raw API
   * responses — then images are matched to markdown references by order. */
  id?: string;
  image_id?: string;
  image_base64?: string | null;
  top_left_x?: number;
  top_left_y?: number;
  bottom_right_x?: number;
  bottom_right_y?: number;
}

export interface OcrTable {
  id?: string;
  content?: string | null;
  format?: string;
}

export interface OcrPage {
  index: number;
  markdown: string;
  images?: OcrImage[] | Record<string, string> | null;
  dimensions?: { dpi: number; height: number; width: number } | null;
  blocks?: unknown[] | null;
  header?: string | null;
  footer?: string | null;
  tables?: OcrTable[] | null;
}

export interface OcrResponse {
  pages: OcrPage[];
  model: string;
  usage_info?: {
    pages_processed: number;
    doc_size_bytes?: number | null;
  };
}

export interface ExtractedImage {
  /** File name to write, e.g. "img-0.png" (extension included) */
  fileName: string;
  /** Raw base64 payload (no data: prefix) */
  base64: string;
  /** The image_id used inside the page markdown */
  imageId: string;
  /** Image file extension, e.g. "png" */
  ext: string;
}

export interface ExtractedTable {
  /** File name to write, e.g. "tbl-0.md" */
  fileName: string;
  /** Table content in the configured table format */
  content: string;
  /** The table id used in the page markdown placeholder */
  tableId: string;
}

export interface DocumentMeta {
  title?: string;
  authors?: string;
  date?: string;
  doi?: string;
  url?: string;
  sourceFileName?: string;
  model?: string;
  pagesProcessed?: number;
}

/** Convert a binary string (one char per byte) to bytes. */
export function binaryStringToBytes(bin: string): Uint8Array {
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i) & 0xff;
  }
  return out;
}

/** Convert bytes to a base64 string (chunked to avoid call-stack limits). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/** Convert a base64 string (no data: prefix) to bytes. */
export function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64);
  return binaryStringToBytes(bin);
}

/** Strip an optional `data:image/...;base64,` prefix, return [base64, ext]. */
export function splitDataUri(uri: string): { base64: string; ext: string } {
  const match = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.*)$/s.exec(uri);
  if (match) {
    const ext = match[1] === "jpeg" ? "jpg" : match[1].toLowerCase();
    return { base64: match[2], ext };
  }
  return { base64: uri, ext: "png" };
}

/** Build a multipart/form-data body as a single Uint8Array (binary-safe). */
export function buildMultipartBody(
  fields: Record<string, string>,
  fileField: string,
  fileName: string,
  fileBytes: Uint8Array,
  fileContentType: string,
  boundary: string,
): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      enc.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  parts.push(
    enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${fileContentType}\r\n\r\n`,
    ),
  );
  parts.push(fileBytes);
  parts.push(enc.encode(`\r\n--${boundary}--\r\n`));
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * Validate the optional `pages` preference.
 * Accepts "" (all pages) or a comma-separated list of 0-based page numbers
 * and ranges, e.g. "0,1,2" or "0-5" or "0,2-4".
 * Returns undefined for "all pages", otherwise the normalized string.
 */
export function validatePagesPref(input: string): string | undefined {
  const trimmed = (input ?? "").trim();
  if (!trimmed) {
    return undefined;
  }
  const pattern = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;
  if (!pattern.test(trimmed)) {
    throw new Error(
      `Invalid pages preference "${trimmed}". Use e.g. "0-9" or "0,2,5".`,
    );
  }
  return trimmed;
}

/** Guess a file extension from a data: URI, defaulting to png. */
export function imageExtensionFromDataUri(uri: string): string {
  return splitDataUri(uri).ext;
}

/**
 * Rough PDF page count by scanning raw bytes for "/Type /Page" markers
 * (not followed by a letter, so "/Pages" is excluded). Returns null when no
 * markers are found (e.g. compressed object streams).
 */
export function countPdfPages(bytes: Uint8Array): number | null {
  const needle = new TextEncoder().encode("/Type");
  const page = new TextEncoder().encode("/Page");
  let count = 0;
  let i = 0;
  while (i <= bytes.length - needle.length) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (!match) {
      i++;
      continue;
    }
    let k = i + needle.length;
    while (
      k < bytes.length &&
      (bytes[k] === 0x20 ||
        bytes[k] === 0x09 ||
        bytes[k] === 0x0a ||
        bytes[k] === 0x0d)
    ) {
      k++;
    }
    let m = 0;
    for (; m < page.length; m++) {
      if (k + m >= bytes.length || bytes[k + m] !== page[m]) {
        break;
      }
    }
    if (m === page.length) {
      const next = bytes[k + m];
      const isLetter =
        next !== undefined &&
        ((next >= 65 && next <= 90) || (next >= 97 && next <= 122));
      if (!isLetter) {
        count++;
        i = k + m;
        continue;
      }
    }
    i++;
  }
  return count > 0 ? count : null;
}

/** Ensure an image file name has an extension. */
export function ensureImageFileName(imageId: string, ext: string): string {
  return /\.[a-zA-Z0-9]{2,5}$/.test(imageId) ? imageId : `${imageId}.${ext}`;
}

/** Ensure a table file name has an extension matching its format. */
export function ensureTableFileName(id: string, format?: string): string {
  if (/\.[a-zA-Z0-9]{2,5}$/.test(id)) {
    return id;
  }
  return `${id}.${format === "html" ? "html" : "md"}`;
}

/**
 * Rewrite markdown image links that reference OCR image ids to point at
 * `images/<fileName>`. Links whose URL matches an image id (exactly or as a
 * path suffix) are rewritten; all other links are left untouched.
 */
export function rewriteImageLinks(
  markdown: string,
  images: ExtractedImage[],
  imagesDir = "images",
): string {
  if (!images.length) {
    return markdown;
  }
  return markdown.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (whole, alt: string, url: string) => {
      const base = url.split("/").pop() ?? url;
      const hit = images.find(
        (img) => img.imageId === base || img.imageId === url,
      );
      if (!hit) {
        return whole;
      }
      return `![${alt}](${imagesDir}/${hit.fileName})`;
    },
  );
}

/**
 * Assemble the full document Markdown from OCR pages and extract the images
 * that should be written to disk.
 *
 * Image matching: each `pages[].images` entry is matched to the image link
 * in the page markdown (`![alt](img-0.jpeg)`) — by `image_id` when present,
 * otherwise by order of appearance (newer OCR responses omit `image_id`).
 */
export function assembleMarkdown(
  pages: OcrPage[],
  options: {
    includeImages: boolean;
    pageSeparator?: string;
    imagesDir?: string;
    /** When true, tables are collected for writing to separate files and the
     * markdown links to them; when false (default) tables are inlined. */
    tablesToFile?: boolean;
    tablesDir?: string;
  },
): { markdown: string; images: ExtractedImage[]; tables: ExtractedTable[] } {
  const imagesDir = options.imagesDir ?? "images";
  const tablesDir = options.tablesDir ?? "md_tables";
  const tablesToFile = options.tablesToFile ?? false;
  const sorted = [...pages].sort((a, b) => a.index - b.index);
  const separator = options.pageSeparator ?? "\n\n";
  const images: ExtractedImage[] = [];
  const tables: ExtractedTable[] = [];
  const usedFileNames = new Set<string>();
  const parts: string[] = [];
  for (const page of sorted) {
    let md = page.markdown ?? "";
    // Tables: inline the content directly into the markdown by default, or
    // (tablesToFile) collect them for separate files and link to those.
    for (const table of page.tables ?? []) {
      const content = table.content ?? "";
      if (!content) {
        continue;
      }
      const id = table.id ?? "";
      if (!tablesToFile) {
        if (id && md.includes(id)) {
          // Placeholder link like [tbl-0.md](tbl-0.md) — replace the whole
          // link with the table content, then any remaining bare id.
          md = md.split(`[${id}](${id})`).join(content);
          md = md.split(`![${id}](${id})`).join(content);
          md = md.split(id).join(content);
        } else {
          md = `${md}\n\n${content}`;
        }
        continue;
      }
      let fileName = ensureTableFileName(
        id || `table-${tables.length}`,
        table.format,
      );
      if (usedFileNames.has(fileName)) {
        fileName = `p${page.index}-${fileName}`;
      }
      usedFileNames.add(fileName);
      const link = `${tablesDir}/${fileName}`;
      if (id && md.includes(`[${id}](${id})`)) {
        md = md.split(`[${id}](${id})`).join(`[${id}](${link})`);
      } else if (id && md.includes(`![${id}](${id})`)) {
        md = md.split(`![${id}](${id})`).join(`[${id}](${link})`);
      } else if (id && md.includes(id)) {
        md = md.split(id).join(`[${id}](${link})`);
      } else {
        md = `${md}\n\n[${id || fileName}](${link})`;
      }
      tables.push({ fileName, content, tableId: id });
    }
    const pageImages: ExtractedImage[] = [];
    if (options.includeImages && page.images) {
      // `images` may be an array of entries or a map of image_id -> base64.
      const entries: OcrImage[] = Array.isArray(page.images)
        ? page.images
        : Object.entries(page.images).map(([id, b64]) => ({
            image_id: id,
            image_base64: b64 as string,
          }));
      // Image link targets in this page's markdown, in order of appearance.
      const refs = [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map(
        (m) => m[1],
      );
      entries.forEach((img, i) => {
        if (!img.image_base64) {
          return;
        }
        const { base64, ext } = splitDataUri(img.image_base64);
        const refId = img.id ?? img.image_id ?? refs[i];
        let fileName = ensureImageFileName(refId ?? `img-${i}`, ext);
        if (usedFileNames.has(fileName)) {
          fileName = `p${page.index}-${fileName}`;
        }
        usedFileNames.add(fileName);
        pageImages.push({
          fileName,
          base64,
          imageId: refId ?? fileName,
          ext,
        });
      });
    }
    images.push(...pageImages);
    parts.push(rewriteImageLinks(md, pageImages, imagesDir));
  }
  return { markdown: parts.join(separator), images, tables };
}

function yamlEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Build a YAML frontmatter block with the Zotero item metadata. */
export function buildFrontmatter(meta: DocumentMeta): string {
  const lines: string[] = ["---"];
  if (meta.title) {
    lines.push(`title: "${yamlEscape(meta.title)}"`);
  }
  if (meta.authors) {
    lines.push(`authors: "${yamlEscape(meta.authors)}"`);
  }
  if (meta.date) {
    lines.push(`date: "${yamlEscape(meta.date)}"`);
  }
  if (meta.doi) {
    lines.push(`doi: "${yamlEscape(meta.doi)}"`);
  }
  if (meta.url) {
    lines.push(`url: "${yamlEscape(meta.url)}"`);
  }
  if (meta.sourceFileName) {
    lines.push(`source_pdf: "${yamlEscape(meta.sourceFileName)}"`);
  }
  if (meta.model) {
    lines.push(`ocr_model: "${yamlEscape(meta.model)}"`);
  }
  if (typeof meta.pagesProcessed === "number") {
    lines.push(`pages_processed: ${meta.pagesProcessed}`);
  }
  lines.push(`converted_at: "${new Date().toISOString()}"`);
  lines.push("---");
  return lines.join("\n");
}
