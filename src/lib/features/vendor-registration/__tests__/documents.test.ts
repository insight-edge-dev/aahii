import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DOCUMENT_ACCEPT_ATTRIBUTE,
  MAX_DOCUMENT_SIZE_BYTES,
  detectDocumentFormat,
  getFileExtension,
  getRequiredDocuments,
  readDocumentHeader,
  validateDocument,
} from "../validations/documents";
import { SIGNATURES, makeFile } from "./fixtures";

async function check(file: File) {
  return validateDocument(
    "PAN_CARD",
    { name: file.name, size: file.size, type: file.type },
    await readDocumentHeader(file),
  );
}

describe("document format detection", () => {
  it("identifies PDF, JPEG and PNG signatures", () => {
    assert.equal(detectDocumentFormat(Uint8Array.from(SIGNATURES.pdf)), "pdf");
    assert.equal(detectDocumentFormat(Uint8Array.from(SIGNATURES.jpeg)), "jpeg");
    assert.equal(detectDocumentFormat(Uint8Array.from(SIGNATURES.png)), "png");
  });

  it("does not identify SVG, executables, HTML or Office files", () => {
    for (const bytes of [SIGNATURES.svg, SIGNATURES.exe, SIGNATURES.html, SIGNATURES.docx]) {
      assert.equal(detectDocumentFormat(Uint8Array.from(bytes)), null);
    }
  });

  it("requires the PNG IHDR chunk, not just the magic number", () => {
    assert.equal(detectDocumentFormat(Uint8Array.from(SIGNATURES.png.slice(0, 8))), null);
  });

  it("reads extensions case-insensitively", () => {
    assert.equal(getFileExtension("PAN.PDF"), "pdf");
    assert.equal(getFileExtension("scan.final.JpEg"), "jpeg");
    assert.equal(getFileExtension("noextension"), null);
    assert.equal(getFileExtension(".pdf"), null);
    assert.equal(getFileExtension("trailingdot."), null);
  });

  it("restricts the accept attribute to the allowlist", () => {
    assert.equal(
      DOCUMENT_ACCEPT_ATTRIBUTE,
      ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png",
    );
  });
});

describe("validateDocument", () => {
  const accepted: [string, File][] = [
    ["PDF", makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf")],
    ["JPG", makeFile(SIGNATURES.jpeg, "pan.jpg", "image/jpeg")],
    ["JPEG", makeFile(SIGNATURES.jpeg, "pan.jpeg", "image/jpeg")],
    ["PNG", makeFile(SIGNATURES.png, "pan.png", "image/png")],
    ["uppercase .PDF", makeFile(SIGNATURES.pdf, "PAN.PDF", "application/pdf")],
    ["uppercase .JPG", makeFile(SIGNATURES.jpeg, "PAN.JPG", "image/jpeg")],
    ["PDF with application/octet-stream", makeFile(SIGNATURES.pdf, "pan.pdf", "application/octet-stream")],
    ["PDF with an empty MIME type", makeFile(SIGNATURES.pdf, "pan.pdf", "")],
    ["PNG with a non-standard MIME type", makeFile(SIGNATURES.png, "pan.png", "image/x-png")],
  ];

  for (const [label, file] of accepted) {
    it(`accepts a valid ${label}`, async () => {
      const result = await check(file);
      assert.equal(result.ok, true, JSON.stringify(result));
    });
  }

  const rejected: [string, File, string][] = [
    ["an empty file", new File([], "pan.pdf", { type: "application/pdf" }), "EMPTY_FILE"],
    ["SVG", makeFile(SIGNATURES.svg, "pan.svg", "image/svg+xml"), "UNSUPPORTED_FILE_TYPE"],
    ["SVG renamed to .png", makeFile(SIGNATURES.svg, "pan.png", "image/png"), "FILE_SIGNATURE_MISMATCH"],
    ["an executable", makeFile(SIGNATURES.exe, "pan.exe", "application/x-msdownload"), "UNSUPPORTED_FILE_TYPE"],
    ["an executable renamed to .pdf", makeFile(SIGNATURES.exe, "pan.pdf", "application/pdf"), "FILE_SIGNATURE_MISMATCH"],
    ["HTML declared as image/png", makeFile(SIGNATURES.html, "pan.png", "image/png"), "FILE_SIGNATURE_MISMATCH"],
    ["a Word document", makeFile(SIGNATURES.docx, "pan.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "UNSUPPORTED_FILE_TYPE"],
    ["a PNG with a .pdf extension", makeFile(SIGNATURES.png, "pan.pdf", "application/pdf"), "FILE_SIGNATURE_MISMATCH"],
    ["a JPEG with a .png extension", makeFile(SIGNATURES.jpeg, "pan.png", "image/png"), "FILE_SIGNATURE_MISMATCH"],
    ["a file with no extension", makeFile(SIGNATURES.pdf, "pan", "application/pdf"), "UNSUPPORTED_FILE_TYPE"],
    ["HEIC", makeFile(SIGNATURES.jpeg, "pan.heic", "image/heic"), "UNSUPPORTED_FILE_TYPE"],
  ];

  for (const [label, file, code] of rejected) {
    it(`rejects ${label}`, async () => {
      const result = await check(file);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.issue.code, code);
        assert.match(result.issue.message, /^PAN Card /);
      }
    });
  }

  it("accepts a file of exactly 300 KB", async () => {
    const file = makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", MAX_DOCUMENT_SIZE_BYTES);
    assert.equal(file.size, 300 * 1024);
    assert.equal((await check(file)).ok, true);
  });

  it("rejects a file one byte over 300 KB", async () => {
    const file = makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", MAX_DOCUMENT_SIZE_BYTES + 1);
    const result = await check(file);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.issue.code, "FILE_TOO_LARGE");
      assert.equal(result.issue.message, "PAN Card exceeds the 300 KB limit.");
    }
  });
});

describe("getRequiredDocuments", () => {
  const base = { taxDetails: { gstApplicable: false, msmeApplicable: false } };

  it("always requires PAN, cheque and declaration", () => {
    assert.deepEqual(getRequiredDocuments(base), ["PAN_CARD", "CANCELLED_CHEQUE", "DECLARATION_FORM"]);
  });

  it("requires GST and MSME certificates only when applicable", () => {
    const required = getRequiredDocuments({ taxDetails: { gstApplicable: true, msmeApplicable: true } });
    assert.ok(required.includes("GST_CERTIFICATE"));
    assert.ok(required.includes("MSME_CERTIFICATE"));
  });

  it("requires flagged optional documents", () => {
    const required = getRequiredDocuments({ ...base, documentFlags: { hasItrYear1: true } });
    assert.ok(required.includes("ITR_YEAR_1"));
    assert.ok(!required.includes("ITR_YEAR_2"));
  });
});
