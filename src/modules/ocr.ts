// Deep imports: the package root also exports voice-agent code with optional
// peer deps (@livekit/rtc-node etc.) that we don't want to bundle.
import { Files } from "@mistralai/mistralai/sdk/files.js";
import { Ocr } from "@mistralai/mistralai/sdk/ocr.js";
import { HTTPClient } from "@mistralai/mistralai/lib/http.js";
import type { Fetcher } from "@mistralai/mistralai/lib/http.js";
import type { SDKOptions } from "@mistralai/mistralai/lib/config.js";
import { getPref } from "../utils/prefs";
import {
  assembleMarkdown,
  base64ToBytes,
  binaryStringToBytes,
  buildFrontmatter,
  bytesToBase64,
  countPdfPages,
  OcrResponse,
  validatePagesPref,
} from "../utils/markdown";

/** PDFs up to this size are sent inline as a base64 data URI. */
const INLINE_MAX_BYTES = 15 * 1024 * 1024;

function apiKey(): string {
  const key = getPref("apiKey");
  if (!key) {
    throw new Error(
      "Mistral API key is not set. Open Zotero Preferences → Mistral OCR and enter your API key from https://console.mistral.ai.",
    );
  }
  return key;
}

/**
 * Fallback fetcher for sandboxes without global fetch: routes the SDK's
 * Request objects through Zotero.HTTP (which handles retries/redirects).
 */
const zoteroFetcher: Fetcher = async (input, init) => {
  // The SDK calls fetcher(req) with a single Request argument (init is
  // undefined), so read url/method/headers/body from the Request itself.
  const req =
    input && typeof (input as Request).arrayBuffer === "function"
      ? (input as Request)
      : new Request(input as RequestInfo, init);
  const url = req.url;
  const method = req.method;
  const headers: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const buf = new Uint8Array(await req.arrayBuffer());
  const xhr = await Zotero.HTTP.request(method, url, {
    headers,
    body: buf && buf.length ? buf : undefined,
    successCodes: false,
    timeout: 0, // OCR on large PDFs can take minutes; 0 = no timeout
    errorDelayMax: 0,
    responseType: "text",
  });
  const respHeaders: Record<string, string> = {};
  for (const line of (xhr.getAllResponseHeaders() || "").split(/[\r\n]+/)) {
    const i = line.indexOf(":");
    if (i > 0) {
      respHeaders[line.slice(0, i).trim().toLowerCase()] = line
        .slice(i + 1)
        .trim();
    }
  }
  return new Response(xhr.responseText, {
    status: xhr.status,
    headers: respHeaders,
  });
};

/** Mistral SDK clients; use global fetch when available. */
function makeClients(): { ocr: Ocr; files: Files } {
  const options: SDKOptions = {
    apiKey: apiKey(),
    timeoutMs: 0, // no client-side timeout; OCR can run for minutes
  };
  const apiUrl = (getPref("apiUrl") ?? "").trim();
  if (apiUrl) {
    try {
      options.serverURL = new URL(apiUrl).href;
    } catch {
      throw new Error(
        `Invalid API base URL "${apiUrl}" in the plugin preferences.`,
      );
    }
  }
  if (
    typeof fetch !== "function" ||
    typeof Request !== "function" ||
    (globalThis as any).__forceZoteroFetcher
  ) {
    options.httpClient = new HTTPClient({ fetcher: zoteroFetcher });
  }
  return { ocr: new Ocr(options), files: new Files(options) };
}

/** Read a local file as bytes, binary-safe. */
async function readFileBytes(path: string): Promise<Uint8Array> {
  // Prefer the binary-string API: getContentsAsync may decode the file as
  // text, which corrupts PDFs (observed in the Zotero sandbox: the server
  // received a truncated document and returned empty markdown).
  const file = Zotero.File as any;
  if (typeof file.getBinaryContentsAsync === "function") {
    return binaryStringToBytes(await file.getBinaryContentsAsync(path));
  }
  const contents = await Zotero.File.getContentsAsync(path);
  if (typeof contents === "string") {
    return binaryStringToBytes(contents);
  }
  if (contents instanceof Uint8Array) {
    return contents;
  }
  return new Uint8Array(contents as ArrayBuffer);
}

/** Upload a local PDF via the SDK files API (purpose=ocr). */
async function uploadPdfFile(
  files: Files,
  filePath: string,
  fileName: string,
): Promise<string> {
  const bytes = await readFileBytes(filePath);
  const resp = await files.upload({
    file: { fileName, content: bytes },
    purpose: "ocr",
  });
  if (!resp?.id) {
    throw new Error(`File upload returned no id: ${JSON.stringify(resp)}`);
  }
  return resp.id;
}

async function deleteUploadedFile(files: Files, fileId: string): Promise<void> {
  try {
    await files.delete({ fileId });
  } catch (e) {
    ztoolkit.log(`Failed to delete uploaded file ${fileId}`, e);
  }
}

/** Map the SDK response onto our plain OCR types. */
function toOcrResponse(response: {
  model: string;
  pages?: Array<{
    index: number;
    markdown: string;
    images?: Array<{ id?: string; imageBase64?: string | null }> | null;
    tables?: Array<{
      id?: string;
      content?: string | null;
      format?: string;
    }> | null;
  }> | null;
  usageInfo?: { pagesProcessed?: number; docSizeBytes?: number | null };
}): OcrResponse {
  return {
    model: response.model,
    usage_info: {
      pages_processed: response.usageInfo?.pagesProcessed ?? 0,
      doc_size_bytes: response.usageInfo?.docSizeBytes ?? null,
    },
    pages: (response.pages ?? []).map((p) => ({
      index: p.index,
      markdown: p.markdown,
      images: (p.images ?? []).map((i) => ({
        id: i.id,
        image_base64: i.imageBase64 ?? null,
      })),
      tables: (p.tables ?? []).map((t) => ({
        id: t.id,
        content: t.content,
        format: t.format,
      })),
    })),
  };
}

/** Synchronously write a binary string (one char per byte) to a file. */
function writeBinaryFile(path: string, binary: string): void {
  const file = Zotero.File.pathToFile(path);
  const ostream = Cc[
    "@mozilla.org/network/file-output-stream;1"
  ].createInstance(Ci.nsIFileOutputStream);
  // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE
  ostream.init(file, 0x02 | 0x08 | 0x20, 0o644, 0);
  const bos = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
    Ci.nsIBinaryOutputStream,
  );
  bos.setOutputStream(ostream);
  bos.writeBytes(binary, binary.length);
  bos.close();
  ostream.close();
}

interface ConvertResult {
  mdPath: string;
  imageCount: number;
  tableCount: number;
  pagesProcessed: number;
  attachmentItemID: number;
}

/** Run the full conversion for one PDF attachment item. */
export async function convertAttachment(
  attachment: Zotero.Item,
  progress?: (text: string, progress: number) => void,
): Promise<ConvertResult> {
  const filePath = await attachment.getFilePathAsync();
  if (!filePath) {
    throw new Error(
      `Attachment "${attachment.getField("title") || attachment.id}" has no local file (it may be a linked URL).`,
    );
  }
  const nsFile = Zotero.File.pathToFile(filePath);
  if (!nsFile.exists()) {
    throw new Error(`PDF file not found on disk: ${filePath}`);
  }
  const fileName = nsFile.leafName;
  const parentDir = nsFile.parent?.path ?? "";
  const baseName = fileName.replace(/\.pdf$/i, "");
  const sizeMB = nsFile.fileSize / (1024 * 1024);

  // Guardrails: confirm before large/expensive jobs.
  const maxPages = getPref("maxPages");
  const maxFileSizeMB = getPref("maxFileSizeMB");
  let pageCount: number | null = null;
  try {
    pageCount = countPdfPages(await readFileBytes(filePath));
  } catch (e) {
    ztoolkit.log("Could not estimate page count", e);
  }
  const overPages = pageCount !== null && maxPages > 0 && pageCount > maxPages;
  const overSize = maxFileSizeMB > 0 && sizeMB > maxFileSizeMB;
  if (overPages || overSize) {
    const reasons: string[] = [];
    if (overPages) {
      reasons.push(`~${pageCount} pages (limit ${maxPages})`);
    }
    if (overSize) {
      reasons.push(`${sizeMB.toFixed(1)} MB (limit ${maxFileSizeMB} MB)`);
    }
    const proceed = Zotero.getMainWindow().confirm(
      `Convert "${fileName}" to Markdown with Mistral OCR?\n\n` +
        `${reasons.join(" and ")}. OCR 4.1 is billed per input token (~$4-5 per M tokens), ` +
        `so a large document can incur a noticeable cost.\n\nProceed?`,
    );
    if (!proceed) {
      throw new Error("Cancelled by user.");
    }
  }

  const model = getPref("model") || "mistral-ocr-latest";
  const includeImages = getPref("includeImages");
  const excludeHeadersFooters = getPref("excludeHeadersFooters");
  const tableFormat = getPref("tableFormat") === "html" ? "html" : "markdown";
  const pages = validatePagesPref(getPref("pages") ?? "");

  progress?.(`Preparing ${fileName}…`, 10);

  const { ocr, files } = makeClients();
  let document:
    | { type: "document_url"; documentUrl: string; documentName: string }
    | { type: "file"; fileId: string };
  let uploadedFileId: string | null = null;
  if (nsFile.fileSize <= INLINE_MAX_BYTES) {
    // Inline as a base64 data URI (Zotero.File.generateDataURI turned async
    // in Zotero 8, so build it from the raw bytes ourselves).
    const dataUri = `data:application/pdf;base64,${bytesToBase64(await readFileBytes(filePath))}`;
    document = {
      type: "document_url",
      documentUrl: dataUri,
      documentName: fileName,
    };
  } else {
    progress?.(`Uploading ${fileName} to Mistral…`, 20);
    uploadedFileId = await uploadPdfFile(files, filePath, fileName);
    document = { type: "file", fileId: uploadedFileId };
  }

  let response: OcrResponse;
  try {
    progress?.(`Running OCR (${model})…`, 40);
    const sdkResponse = await ocr.process({
      model,
      document,
      includeImageBase64: includeImages,
      tableFormat,
      // Pull page headers/footers out of the markdown into separate fields.
      extractHeader: excludeHeadersFooters,
      extractFooter: excludeHeadersFooters,
      ...(pages ? { pages } : {}),
    });
    response = toOcrResponse(sdkResponse);
  } catch (e) {
    const err = e as Error & { statusCode?: number };
    throw new Error(
      `Mistral OCR failed${err.statusCode ? ` (HTTP ${err.statusCode})` : ""}: ${err.message}`,
      { cause: e },
    );
  } finally {
    if (uploadedFileId) {
      await deleteUploadedFile(files, uploadedFileId);
    }
  }

  if (!response?.pages?.length) {
    throw new Error(`OCR returned no pages: ${JSON.stringify(response)}`);
  }

  progress?.("Assembling Markdown…", 80);
  const imagesDirName = "md_images";
  const tablesDirName = "md_tables";
  const tablesToFile = getPref("tablesToFile");
  const { markdown, images, tables } = assembleMarkdown(response.pages, {
    includeImages,
    imagesDir: imagesDirName,
    tablesToFile,
    tablesDir: tablesDirName,
  });

  const rawParentID = attachment.parentItemID;
  const parentItemID =
    typeof rawParentID === "number" ? rawParentID : undefined;
  const parent = parentItemID ? Zotero.Items.get(parentItemID) : false;
  const creators = parent ? parent.getCreators() : [];
  const authors = creators
    .map(
      (c) => c.lastName || [c.firstName, c.lastName].filter(Boolean).join(" "),
    )
    .filter(Boolean)
    .join(", ");

  const frontmatter = buildFrontmatter({
    title: (parent && parent.getField("title")) || baseName,
    authors,
    date: (parent && parent.getField("date")) || undefined,
    doi: (parent && parent.getField("DOI")) || undefined,
    url: (parent && parent.getField("url")) || undefined,
    sourceFileName: fileName,
    model: response.model || model,
    pagesProcessed: response.usage_info?.pages_processed,
  });

  const mdPath = `${parentDir}/${baseName}.md`;
  const excludeMetadata = getPref("excludeMetadata");
  const mdContent = excludeMetadata
    ? `${markdown}\n`
    : `${frontmatter}\n\n${markdown}\n`;
  await Zotero.File.putContentsAsync(mdPath, mdContent);

  let imageCount = 0;
  if (images.length) {
    const imagesDir = `${parentDir}/${imagesDirName}`;
    const dirFile = Zotero.File.pathToFile(imagesDir);
    if (!dirFile.exists()) {
      dirFile.create(Components.interfaces.nsIFile.DIRECTORY_TYPE ?? 1, 0o755);
    }
    // putContentsAsync(ArrayBuffer) fails in the plugin sandbox
    // (nsIAsyncStreamCopier2.init). Write binary via IOUtils if available,
    // else via a raw nsIBinaryOutputStream.
    let IOUtils: any = null;
    for (const mod of [
      "resource://gre/modules/IOUtils.sys.mjs",
      "resource://gre/modules/IOUtils.jsm",
    ]) {
      try {
        IOUtils = (ChromeUtils.importESModule(mod) as any).IOUtils;
        break;
      } catch {
        // try next module path
      }
    }
    for (const img of images) {
      const imgPath = `${imagesDir}/${img.fileName}`;
      if (IOUtils) {
        await IOUtils.writeAtomic(imgPath, base64ToBytes(img.base64), {
          tmpPath: `${imgPath}.tmp`,
        });
      } else {
        writeBinaryFile(imgPath, atob(img.base64));
      }
      imageCount++;
    }
  }

  let tableCount = 0;
  if (tables.length) {
    const tablesDir = `${parentDir}/${tablesDirName}`;
    const tablesDirFile = Zotero.File.pathToFile(tablesDir);
    if (!tablesDirFile.exists()) {
      tablesDirFile.create(
        Components.interfaces.nsIFile.DIRECTORY_TYPE ?? 1,
        0o755,
      );
    }
    for (const table of tables) {
      await Zotero.File.putContentsAsync(
        `${tablesDir}/${table.fileName}`,
        table.content,
      );
      tableCount++;
    }
  }

  progress?.("Adding Markdown attachment to Zotero…", 90);
  const mdItem = await Zotero.Attachments.linkFromFile({
    file: mdPath,
    parentItemID,
    title: `${baseName}.md`,
    contentType: "text/markdown",
  });
  // Best effort: Zotero 8 rejects setField("contentType") for attachments
  // ("not a valid itemData field"), so don't fail the conversion over it.
  try {
    mdItem.setField("contentType", "text/markdown");
    await mdItem.saveTx();
  } catch (e) {
    ztoolkit.log("Could not set contentType on markdown attachment", e);
  }

  progress?.("Done", 100);
  return {
    mdPath,
    imageCount,
    tableCount,
    pagesProcessed:
      response.usage_info?.pages_processed ?? response.pages.length,
    attachmentItemID: mdItem.id,
  };
}

/** Debug helper: run a raw SDK OCR call and describe the response shape. */
export async function debugRawOcr(filePath: string): Promise<string> {
  const { ocr } = makeClients();
  const bytes = await readFileBytes(filePath);
  const dataUri = `data:application/pdf;base64,${bytesToBase64(bytes)}`;
  const resp = await ocr.process({
    model: getPref("model") || "mistral-ocr-latest",
    document: {
      type: "document_url",
      documentUrl: dataUri,
      documentName: filePath.split("/").pop()!,
    },
    includeImageBase64: true,
    extractHeader: true,
    extractFooter: true,
  });
  const p0 = resp.pages?.[0] as any;
  return JSON.stringify({
    model: resp.model,
    usageInfo: resp.usageInfo,
    pageCount: resp.pages?.length,
    page0Keys: p0 ? Object.keys(p0) : null,
    page0MarkdownLen: p0?.markdown?.length ?? null,
    page0MarkdownHead: p0?.markdown?.slice(0, 200) ?? null,
    page0Images: p0?.images?.map((i: any) => Object.keys(i)),
  });
}

/** Convert every given PDF attachment, showing progress and alerting on errors. */
export async function convertSelectedAttachments(
  attachments: Zotero.Item[],
): Promise<void> {
  const pdfs = attachments.filter(
    (item) => item.isAttachment() && item.isPDFAttachment(),
  );
  if (!pdfs.length) {
    return;
  }
  const win = Zotero.getMainWindow();
  for (const [i, attachment] of pdfs.entries()) {
    const pw = new ztoolkit.ProgressWindow(addon.data.config.addonName, {
      closeOnClick: true,
      closeTime: -1,
    })
      .createLine({
        text: `[${i + 1}/${pdfs.length}] ${attachment.getField("title") || attachment.id}`,
        type: "default",
        progress: 0,
      })
      .show();
    try {
      const result = await convertAttachment(attachment, (text, progress) => {
        pw.changeLine({ text: `[${i + 1}/${pdfs.length}] ${text}`, progress });
      });
      pw.changeLine({
        text: `Done: ${result.mdPath} (${result.pagesProcessed} pages, ${result.imageCount} images)`,
        type: "success",
        progress: 100,
      });
      pw.startCloseTimer(8000);
    } catch (e) {
      ztoolkit.log("OCR conversion failed", e);
      pw.changeLine({
        text: `Failed: ${(e as Error).message}`,
        type: "fail",
        progress: 100,
      });
      pw.startCloseTimer(15000);
      win.alert(
        `Mistral OCR failed for "${attachment.getField("title")}":\n\n${(e as Error).message}`,
      );
    }
  }
}
