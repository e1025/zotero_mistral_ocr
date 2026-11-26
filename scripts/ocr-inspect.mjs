/* global console, process, fetch */
// Debug helper: call POST /v1/ocr on one page of a PDF and dump the raw
// shape of pages[].images so we can map the OCR 4.1 response correctly.
// usage: node scripts/ocr-inspect.mjs <pdf> [pages]
import fs from "node:fs";
import path from "node:path";

const pdf = process.argv[2] ?? path.join(process.cwd(), "test.pdf");
const pages = process.argv[3] ?? "0";
const keyFile = path.join(process.cwd(), ".scaffold/e2e-api-key.txt");
const apiKey =
  process.env.MISTRAL_API_KEY || fs.readFileSync(keyFile, "utf8").trim();

const b64 = fs.readFileSync(pdf).toString("base64");
const res = await fetch("https://api.mistral.ai/v1/ocr", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  },
  body: JSON.stringify({
    model: "mistral-ocr-latest",
    document: {
      type: "document_url",
      document_url: `data:application/pdf;base64,${b64}`,
      document_name: path.basename(pdf),
    },
    include_image_base64: true,
    extract_header: true,
    extract_footer: true,
    table_format: "markdown",
    pages,
  }),
});
const body = await res.json();
if (!res.ok) {
  console.error("HTTP", res.status, JSON.stringify(body).slice(0, 2000));
  process.exit(1);
}
for (const page of body.pages ?? []) {
  console.log("page", page.index, "keys:", Object.keys(page).join(","));
  console.log(
    "images:",
    JSON.stringify(page.images?.map((i) => Object.keys(i))),
  );
  const img0 = page.images?.[0];
  if (img0) {
    const copy = { ...img0 };
    if (copy.image_base64)
      copy.image_base64 = copy.image_base64.slice(0, 60) + "...";
    console.log("images[0]:", JSON.stringify(copy));
  }
  const md = page.markdown ?? "";
  const links = md.match(/!\[[^\]]*\]\([^)]*\)/g) ?? [];
  console.log("image links in markdown:", JSON.stringify(links.slice(0, 5)));
  console.log(
    "tables:",
    JSON.stringify(
      (page.tables ?? []).map((t) => ({
        id: t.id,
        format: t.format,
        contentLen: (t.content ?? "").length,
        contentHead: (t.content ?? "").slice(0, 150),
        idInMarkdown: md.includes(String(t.id)),
      })),
    ),
  );
  console.log("markdown head:", JSON.stringify(md.slice(0, 300)));
}
console.log("model:", body.model, "usage:", JSON.stringify(body.usage_info));
