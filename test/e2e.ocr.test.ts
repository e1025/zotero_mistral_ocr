import { assert } from "chai";

// Use the plugin's public API (Zotero.ZoteroOcr.api) instead of importing
// src/modules/ocr directly, so the test bundle doesn't pull in the SDK.
const convertAttachment = (attachment: any, progress?: any) =>
  (Zotero as any).ZoteroOcr.api.convertAttachment(attachment, progress);

// End-to-end test against the real Mistral OCR API.
// The API key is read from a gitignored file (.scaffold/e2e-api-key.txt,
// mode 0600) that is NOT committed. If the file is missing, the test skips.
const KEY_FILE = "/home/diode/Projects/zotero_ocr/.scaffold/e2e-api-key.txt";
// Real test paper committed in the repo root; fall back to a generated PDF.
const REAL_PDF =
  "/home/diode/Projects/zotero_ocr/Chong Lin et al. - 2002 - Local stability of limit cycles for time-delay relay-feedback systems.pdf";

/** Build a minimal valid one-page PDF containing the given text. */
function buildMinimalPdf(text: string): string {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const content = `BT /F1 24 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return pdf;
}

describe("e2e: mistral OCR conversion", function () {
  this.timeout(180000);

  it("converts a PDF attachment to markdown via the real API", async function () {
    if (!Zotero.File.pathToFile(KEY_FILE).exists()) {
      console.log(`[e2e] skipping: ${KEY_FILE} not found`);
      this.skip();
    }
    // Make the plugin's globals available to the bundled module under test.
    const g = globalThis as any;
    g.addon = g.addon ?? (Zotero as any).ZoteroOcr;
    g.ztoolkit = g.ztoolkit ?? (Zotero as any).ZoteroOcr.data.ztoolkit;

    const apiKey = (await Zotero.File.getContentsAsync(KEY_FILE)).trim();
    assert.isNotEmpty(apiKey, "API key file is empty");
    Zotero.Prefs.set("extensions.zotero.zoteroocr.apiKey", apiKey, true);

    // Create a parent item and a real PDF attachment from a generated PDF.
    const parent = new Zotero.Item("book");
    parent.setField("title", "E2E Test Paper");
    parent.setField("date", "2026");
    parent.setCreator(0, {
      firstName: "Ada",
      lastName: "Lovelace",
      creatorType: "author",
    });
    await parent.saveTx();

    const useRealPdf = Zotero.File.pathToFile(REAL_PDF).exists();
    let pdfPath = REAL_PDF;
    let pdfBaseName =
      "Chong Lin et al. - 2002 - Local stability of limit cycles for time-delay relay-feedback systems";
    if (!useRealPdf) {
      pdfPath = `${Zotero.Profile.dir.path}/e2e-test.pdf`;
      pdfBaseName = "e2e-test";
      await Zotero.File.putContentsAsync(
        pdfPath,
        buildMinimalPdf("Hello Mistral OCR end to end test"),
      );
    }
    const attachment = await Zotero.Attachments.importFromFile({
      file: pdfPath,
      parentItemID: parent.id,
      title: `${pdfBaseName}.pdf`,
      contentType: "application/pdf",
    });
    assert.isTrue(attachment.isPDFAttachment());

    const result = await convertAttachment(attachment, () => {});

    // The .md file exists next to the PDF and contains OCR'd text.
    assert.match(result.mdPath, /\.md$/);
    const mdFile = Zotero.File.pathToFile(result.mdPath);
    assert.isTrue(mdFile.exists(), `expected ${result.mdPath} to exist`);
    const md = await Zotero.File.getContentsAsync(result.mdPath);
    assert.include(md, `source_pdf: "${pdfBaseName}.pdf"`);
    assert.include(md, 'title: "E2E Test Paper"');
    assert.include(md, "Lovelace");
    assert.include(md, "ocr_model:");
    // The body (after the frontmatter) must contain real OCR content.
    const body = md.split(/^---$/m)[2] ?? "";
    assert.isAbove(
      body.trim().length,
      1000,
      "markdown body should contain OCR content, got only frontmatter",
    );
    if (!useRealPdf) {
      assert.match(body, /Hello Mistral OCR/i);
      assert.strictEqual(result.pagesProcessed, 1);
    } else {
      assert.isAtLeast(result.pagesProcessed, 1);
      assert.match(body, /limit cycles/i);
    }
    if (result.imageCount > 0) {
      const imagesDir = result.mdPath.replace(/\.md$/, "_images");
      assert.isTrue(
        Zotero.File.pathToFile(imagesDir).exists(),
        `expected ${imagesDir} to exist`,
      );
      assert.strictEqual(result.imageCount, 4);
      // Every image link in the markdown must resolve relative to the .md.
      const mdDir = result.mdPath.replace(/\/[^/]*$/, "");
      const linkTargets =
        body
          .match(/!\[[^\]]*\]\(([^)]+)\)/g)
          ?.map((m) => m.replace(/^!\[[^\]]*\]\(/, "").replace(/\)$/, "")) ??
        [];
      assert.isAtLeast(linkTargets.length, 1, "expected image links in md");
      for (const target of linkTargets) {
        assert.match(
          target,
          /_images\//,
          `link ${target} should use the _images dir`,
        );
        const abs = `${mdDir}/${target}`;
        assert.isTrue(
          Zotero.File.pathToFile(abs).exists(),
          `broken image link: ${target}`,
        );
      }
    }

    // A linked child attachment was registered in Zotero.
    const mdItem = Zotero.Items.get(result.attachmentItemID);
    assert.isTrue(mdItem.isAttachment());
    assert.strictEqual(mdItem.parentItemID, parent.id);
    const linkedPath = await mdItem.getFilePathAsync();
    assert.match(String(linkedPath), /\.md$/);
  });
});
