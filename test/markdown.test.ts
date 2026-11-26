import { assert } from "chai";
import {
  assembleMarkdown,
  base64ToBytes,
  binaryStringToBytes,
  buildFrontmatter,
  buildMultipartBody,
  bytesToBase64,
  countPdfPages,
  ensureImageFileName,
  rewriteImageLinks,
  splitDataUri,
  validatePagesPref,
  OcrPage,
} from "../src/utils/markdown";

describe("markdown utils", function () {
  it("round-trips bytes <-> base64", function () {
    const bytes = binaryStringToBytes("hello \x00\xff world");
    const b64 = bytesToBase64(bytes);
    assert.strictEqual(b64, btoa("hello \x00\xff world"));
    assert.deepStrictEqual(Array.from(base64ToBytes(b64)), Array.from(bytes));
  });

  it("splits data uris", function () {
    const { base64, ext } = splitDataUri("data:image/jpeg;base64,QUJD");
    assert.strictEqual(base64, "QUJD");
    assert.strictEqual(ext, "jpg");
    const raw = splitDataUri("QUJD");
    assert.strictEqual(raw.base64, "QUJD");
    assert.strictEqual(raw.ext, "png");
  });

  it("builds a multipart body containing fields, file and boundary", function () {
    const enc = new TextEncoder();
    const body = buildMultipartBody(
      { purpose: "ocr" },
      "file",
      "paper.pdf",
      enc.encode("PDFBYTES"),
      "application/pdf",
      "BOUNDARY",
    );
    const text = new TextDecoder().decode(body);
    assert.include(text, 'name="purpose"');
    assert.include(text, "ocr");
    assert.include(text, 'name="file"; filename="paper.pdf"');
    assert.include(text, "Content-Type: application/pdf");
    assert.include(text, "PDFBYTES");
    assert.isTrue(text.trimEnd().endsWith("--BOUNDARY--"));
  });

  it("validates the pages preference", function () {
    assert.isUndefined(validatePagesPref(""));
    assert.isUndefined(validatePagesPref("   "));
    assert.strictEqual(validatePagesPref("0-9"), "0-9");
    assert.strictEqual(validatePagesPref("0,2,5-7"), "0,2,5-7");
    assert.throws(() => validatePagesPref("abc"));
    assert.throws(() => validatePagesPref("1-"));
  });

  it("ensures image file names have extensions", function () {
    assert.strictEqual(ensureImageFileName("img-0", "png"), "img-0.png");
    assert.strictEqual(ensureImageFileName("img-0.jpeg", "png"), "img-0.jpeg");
  });

  it("rewrites image links that reference image ids", function () {
    const md = "before ![figure 1](img-0.jpeg) after ![ext](https://x/y.png)";
    const out = rewriteImageLinks(md, [
      {
        fileName: "img-0.jpeg",
        base64: "QUJD",
        imageId: "img-0.jpeg",
        ext: "jpeg",
      },
    ]);
    assert.strictEqual(
      out,
      "before ![figure 1](images/img-0.jpeg) after ![ext](https://x/y.png)",
    );
  });

  it("assembles markdown from pages in index order and extracts images", function () {
    const pages: OcrPage[] = [
      {
        index: 1,
        markdown: "page two ![i](img-1.png)",
        images: [
          { image_id: "img-1.png", image_base64: "data:image/png;base64,QUJD" },
        ],
      },
      { index: 0, markdown: "page one", images: [] },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: true,
    });
    assert.strictEqual(markdown, "page one\n\npage two ![i](images/img-1.png)");
    assert.strictEqual(images.length, 1);
    assert.strictEqual(images[0].fileName, "img-1.png");
    assert.strictEqual(images[0].base64, "QUJD");
  });

  it("matches images to markdown links by order when image_id is absent", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "a ![first](img-0.jpeg) b ![second](img-1.jpeg)",
        images: [
          { image_base64: "data:image/jpeg;base64,QUJD" },
          { image_base64: "data:image/jpeg;base64,REVG" },
        ],
      },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: true,
    });
    assert.strictEqual(
      markdown,
      "a ![first](images/img-0.jpeg) b ![second](images/img-1.jpeg)",
    );
    assert.deepStrictEqual(
      images.map((i) => [i.fileName, i.base64]),
      [
        ["img-0.jpeg", "QUJD"],
        ["img-1.jpeg", "REVG"],
      ],
    );
  });

  it("handles images given as a map of image_id to base64", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "x ![fig](fig-9.png)",
        images: { "fig-9.png": "data:image/png;base64,QUJD" },
      },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: true,
    });
    assert.strictEqual(markdown, "x ![fig](images/fig-9.png)");
    assert.strictEqual(images[0].fileName, "fig-9.png");
  });

  it("uses a custom images directory in rewritten links", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "![fig](img-0.jpeg)",
        images: [{ image_base64: "data:image/jpeg;base64,QUJD" }],
      },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: true,
      imagesDir: "paper_images",
    });
    assert.strictEqual(markdown, "![fig](paper_images/img-0.jpeg)");
    assert.strictEqual(images[0].fileName, "img-0.jpeg");
  });

  it("avoids file name collisions across pages", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "![a](img-0.jpeg)",
        images: [{ image_base64: "data:image/jpeg;base64,QUJD" }],
      },
      {
        index: 1,
        markdown: "![b](img-0.jpeg)",
        images: [{ image_base64: "data:image/jpeg;base64,REVG" }],
      },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: true,
    });
    assert.strictEqual(
      markdown,
      "![a](images/img-0.jpeg)\n\n![b](images/p1-img-0.jpeg)",
    );
    assert.deepStrictEqual(
      images.map((i) => i.fileName),
      ["img-0.jpeg", "p1-img-0.jpeg"],
    );
  });

  it("inlines tables referenced by a placeholder link directly into the markdown", function () {
    const tableContent = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "before [tbl-0.md](tbl-0.md) after",
        tables: [{ id: "tbl-0.md", content: tableContent, format: "markdown" }],
      },
    ];
    const { markdown } = assembleMarkdown(pages, { includeImages: false });
    assert.strictEqual(markdown, `before ${tableContent} after`);
    assert.notInclude(markdown, "tbl-0.md");
  });

  it("inlines tables referenced by a bare id directly into the markdown", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "before table-0 after",
        tables: [
          {
            id: "table-0",
            content: "| a | b |\n| --- | --- |\n| 1 | 2 |",
            format: "markdown",
          },
        ],
      },
    ];
    const { markdown } = assembleMarkdown(pages, { includeImages: false });
    assert.strictEqual(
      markdown,
      "before | a | b |\n| --- | --- |\n| 1 | 2 | after",
    );
    assert.notInclude(markdown, "table-0");
  });

  it("appends tables to the page when the markdown has no reference", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "some text",
        tables: [
          {
            id: "table-1",
            content: "<table><tr><td>1</td></tr></table>",
            format: "html",
          },
        ],
      },
    ];
    const { markdown } = assembleMarkdown(pages, { includeImages: false });
    assert.strictEqual(
      markdown,
      "some text\n\n<table><tr><td>1</td></tr></table>",
    );
  });

  it("links tables to separate files when tablesToFile is on", function () {
    const tableContent = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "before [tbl-0.md](tbl-0.md) after",
        tables: [{ id: "tbl-0.md", content: tableContent, format: "markdown" }],
      },
    ];
    const { markdown, tables } = assembleMarkdown(pages, {
      includeImages: false,
      tablesToFile: true,
      tablesDir: "md_tables",
    });
    assert.strictEqual(markdown, "before [tbl-0.md](md_tables/tbl-0.md) after");
    assert.deepStrictEqual(tables, [
      { fileName: "tbl-0.md", content: tableContent, tableId: "tbl-0.md" },
    ]);
  });

  it("appends a table link at the end of the page when there is no reference", function () {
    const pages: OcrPage[] = [
      {
        index: 2,
        markdown: "some text",
        tables: [{ id: "tbl-1", content: "<table></table>", format: "html" }],
      },
    ];
    const { markdown, tables } = assembleMarkdown(pages, {
      includeImages: false,
      tablesToFile: true,
      tablesDir: "md_tables",
    });
    assert.strictEqual(markdown, "some text\n\n[tbl-1](md_tables/tbl-1.html)");
    assert.strictEqual(tables[0].fileName, "tbl-1.html");
  });

  it("drops images when includeImages is false but keeps text", function () {
    const pages: OcrPage[] = [
      {
        index: 0,
        markdown: "text ![i](img-0.png)",
        images: [{ image_id: "img-0.png", image_base64: "QUJD" }],
      },
    ];
    const { markdown, images } = assembleMarkdown(pages, {
      includeImages: false,
    });
    assert.strictEqual(images.length, 0);
    assert.strictEqual(markdown, "text ![i](img-0.png)");
  });

  it("builds frontmatter with metadata", function () {
    const fm = buildFrontmatter({
      title: 'A "quoted" title',
      authors: "Doe, John",
      doi: "10.1000/xyz",
      sourceFileName: "paper.pdf",
      model: "mistral-ocr-latest",
      pagesProcessed: 12,
    });
    assert.include(fm, 'title: "A \\"quoted\\" title"');
    assert.include(fm, 'authors: "Doe, John"');
    assert.include(fm, 'doi: "10.1000/xyz"');
    assert.include(fm, "pages_processed: 12");
    assert.match(fm, /^---\n/);
    assert.match(fm, /\n---$/);
  });

  it("counts PDF page markers in bytes", function () {
    const pdf = new TextEncoder().encode(
      "1 0 obj<</Type/Pages/Kids[2 0 R]>>endobj 2 0 obj<</Type/Page/Parent 1 0 R>>endobj 3 0 obj<</Type /Page >>endobj",
    );
    assert.strictEqual(countPdfPages(pdf), 2);
    assert.isNull(countPdfPages(new TextEncoder().encode("no pages here")));
  });
});
