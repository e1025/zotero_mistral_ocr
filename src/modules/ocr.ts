import { getPref } from "../utils/prefs";
import {
  assembleMarkdown,
  base64ToBytes,
  binaryStringToBytes,
  buildFrontmatter,
  buildMultipartBody,
  bytesToBase64,
  countPdfPages,
  OcrResponse,
  validatePagesPref,
} from "../utils/markdown";

const API_BASE = "https://api.mistral.ai/v1";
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

interface HttpResult {
  status: number;
  body: any;
}

/** Raw HTTP request; resolves for any status so we can read error bodies. */
async function httpRaw(
  method: string,
  url: string,
  options: {
    body?: string | Uint8Array;
    headers: Record<string, string>;
    responseType?: string;
  },
): Promise<HttpResult> {
  let xhr: XMLHttpRequest;
  try {
    xhr = await Zotero.HTTP.request(method, url, {
      body: options.body,
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        ...options.headers,
      },
      responseType: options.responseType ?? "json",
      successCodes: false,
      timeout: 0, // OCR on large PDFs can take minutes; 0 = no timeout
      errorDelayMax: 0, // we handle retries/errors ourselves
    });
  } catch (e) {
    throw new Error(`Network error calling ${url}: ${(e as Error).message}`, {
      cause: e,
    });
  }
  let body: any = xhr.response;
  if (body == null && xhr.responseText) {
    try {
      body = JSON.parse(xhr.responseText);
    } catch {
      body = xhr.responseText;
    }
  }
  return { status: xhr.status, body };
}

async function httpJson(
  method: string,
  url: string,
  payload?: unknown,
  rawBody?: string | Uint8Array,
  extraHeaders: Record<string, string> = {},
): Promise<any> {
  const { status, body } = await httpRaw(method, url, {
    body:
      rawBody ?? (payload !== undefined ? JSON.stringify(payload) : undefined),
    headers:
      rawBody !== undefined
        ? extraHeaders
        : { "Content-Type": "application/json", ...extraHeaders },
    responseType: "json",
  });
  if (status < 200 || status >= 300) {
    const detail =
      typeof body === "object" && body !== null
        ? JSON.stringify(body)
        : String(body);
    throw new Error(`Mistral API error (HTTP ${status}): ${detail}`);
  }
  return body;
}

/** Upload a local file to POST /v1/files (multipart, purpose=ocr). */
async function uploadPdfFile(
  filePath: string,
  fileName: string,
): Promise<string> {
  const bytes = await readFileBytes(filePath);
  const boundary = `----zoteroocr${Date.now().toString(16)}${Math.random()
    .toString(16)
    .slice(2)}`;
  const body = buildMultipartBody(
    { purpose: "ocr" },
    "file",
    fileName,
    bytes,
    "application/pdf",
    boundary,
  );
  const resp = await httpJson("POST", `${API_BASE}/files`, undefined, body, {
    "Content-Type": `multipart/form-data; boundary=${boundary}`,
  });
  if (!resp?.id) {
    throw new Error(`File upload returned no id: ${JSON.stringify(resp)}`);
  }
  return resp.id as string;
}

async function deleteUploadedFile(fileId: string): Promise<void> {
  try {
    await httpJson("DELETE", `${API_BASE}/files/${fileId}`);
  } catch (e) {
    ztoolkit.log(`Failed to delete uploaded file ${fileId}`, e);
  }
}

/** Read a local file as bytes. */
async function readFileBytes(path: string): Promise<Uint8Array> {
  const contents = await Zotero.File.getContentsAsync(path);
  if (typeof contents === "string") {
    return binaryStringToBytes(contents);
  }
  if (contents instanceof Uint8Array) {
    return contents;
  }
  return new Uint8Array(contents as ArrayBuffer);
}

interface ConvertResult {
  mdPath: string;
  imageCount: number;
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
  const tableFormat = getPref("tableFormat") === "html" ? "html" : "markdown";
  const pages = validatePagesPref(getPref("pages") ?? "");

  progress?.(`Preparing ${fileName}…`, 10);

  let document: Record<string, unknown>;
  let uploadedFileId: string | null = null;
  if (nsFile.fileSize <= INLINE_MAX_BYTES) {
    // Inline as a base64 data URI (Zotero.File.generateDataURI turned async
    // in Zotero 8, so build it from the raw bytes ourselves).
    const dataUri = `data:application/pdf;base64,${bytesToBase64(await readFileBytes(filePath))}`;
    document = {
      type: "document_url",
      document_url: dataUri,
      document_name: fileName,
    };
  } else {
    progress?.(`Uploading ${fileName} to Mistral…`, 20);
    uploadedFileId = await uploadPdfFile(filePath, fileName);
    document = { type: "file", file_id: uploadedFileId };
  }

  let response: OcrResponse;
  try {
    progress?.(`Running OCR (${model})…`, 40);
    response = (await httpJson("POST", `${API_BASE}/ocr`, {
      model,
      document,
      include_image_base64: includeImages,
      table_format: tableFormat,
      ...(pages ? { pages } : {}),
    })) as OcrResponse;
  } finally {
    if (uploadedFileId) {
      await deleteUploadedFile(uploadedFileId);
    }
  }

  if (!response?.pages?.length) {
    throw new Error(`OCR returned no pages: ${JSON.stringify(response)}`);
  }

  progress?.("Assembling Markdown…", 80);
  const { markdown, images } = assembleMarkdown(response.pages, {
    includeImages,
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
  await Zotero.File.putContentsAsync(mdPath, `${frontmatter}\n\n${markdown}\n`);

  let imageCount = 0;
  if (images.length) {
    const imagesDir = `${parentDir}/${baseName}_images`;
    const dirFile = Zotero.File.pathToFile(imagesDir);
    if (!dirFile.exists()) {
      dirFile.create(Components.interfaces.nsIFile.DIRECTORY_TYPE ?? 1, 0o755);
    }
    for (const img of images) {
      const bytes = base64ToBytes(img.base64);
      await Zotero.File.putContentsAsync(
        `${imagesDir}/${img.fileName}`,
        bytes.buffer as ArrayBuffer,
      );
      imageCount++;
    }
  }

  progress?.("Adding Markdown attachment to Zotero…", 90);
  const mdItem = await Zotero.Attachments.linkFromFile({
    file: mdPath,
    parentItemID,
    title: `${baseName}.md`,
    contentType: "text/markdown",
  });
  // linkFromFile may not persist an explicit contentType for .md; set it.
  mdItem.setField("contentType", "text/markdown");
  await mdItem.saveTx();

  progress?.("Done", 100);
  return {
    mdPath,
    imageCount,
    pagesProcessed:
      response.usage_info?.pages_processed ?? response.pages.length,
    attachmentItemID: mdItem.id,
  };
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
