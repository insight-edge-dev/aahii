/**
 * Route-level tests. Only paths that are rejected before any database or
 * Cloudinary call are exercised here, so no external service is contacted.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { POST } from "@/app/api/vendors/register/route";
import {
  SIGNATURES,
  buildFormData,
  captureLogs,
  makeFile,
  requiredFiles,
  validVendorPayload,
} from "./fixtures";

const URL = "http://localhost/api/vendors/register";

async function post(body: BodyInit, headers: Record<string, string> = {}) {
  const { result } = await captureLogs(async () => {
    const response = await POST(new Request(URL, { method: "POST", body, headers }));
    return { status: response.status, body: await response.json() };
  });
  return result;
}

describe("POST /api/vendors/register", () => {
  it("returns 400 with field errors for invalid form fields", async () => {
    const res = await post(buildFormData(validVendorPayload({ email: "bad" }), requiredFiles()));
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, "VALIDATION_FAILED");
    assert.equal(res.body.fieldErrors.email, "Enter a valid email address");
    assert.equal(res.body.message, "Please correct the highlighted fields.");
  });

  it("returns 400 with missingDocuments for missing documents", async () => {
    const res = await post(buildFormData(validVendorPayload(), {}));
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "MISSING_DOCUMENTS");
    assert.deepEqual(res.body.missingDocuments, ["PAN_CARD", "CANCELLED_CHEQUE", "DECLARATION_FORM"]);
  });

  it("returns 422 for a mismatched document signature", async () => {
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.html, "pan.pdf", "application/pdf") };
    const res = await post(buildFormData(validVendorPayload(), files));
    assert.equal(res.status, 422);
    assert.equal(res.body.code, "INVALID_DOCUMENT");
    assert.ok(res.body.fieldErrors.PAN_CARD);
  });

  it("returns 413 for an oversized document", async () => {
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", 300 * 1024 + 1) };
    const res = await post(buildFormData(validVendorPayload(), files));
    assert.equal(res.status, 413);
    assert.equal(res.body.code, "DOCUMENT_TOO_LARGE");
  });

  it("returns 413 before reading a body whose Content-Length is too large", async () => {
    const res = await post("x", { "content-length": String(10 * 1024 * 1024) });
    assert.equal(res.status, 413);
    assert.equal(res.body.code, "PAYLOAD_TOO_LARGE");
  });

  it("returns 400 for a body that isn't multipart form data", async () => {
    const res = await post("not multipart", { "content-type": "text/plain" });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "INVALID_PAYLOAD");
  });

  it("forwards machine-readable document issues", async () => {
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.html, "pan.pdf", "application/pdf") };
    const res = await post(buildFormData(validVendorPayload(), files));
    assert.deepEqual(res.body.documentIssues, { PAN_CARD: "FILE_SIGNATURE_MISMATCH" });
  });

  it("returns 400 for duplicate vendorData fields (B5)", async () => {
    const formData = buildFormData(validVendorPayload(), requiredFiles());
    formData.append("vendorData", JSON.stringify(validVendorPayload()));
    const res = await post(formData);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "INVALID_PAYLOAD");
  });

  it("returns 400 when vendorData is missing (B5)", async () => {
    const formData = new FormData();
    formData.append("PAN_CARD", requiredFiles().PAN_CARD);
    const res = await post(formData);
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "INVALID_PAYLOAD");
  });

  it("never includes stack traces in error bodies", async () => {
    const res = await post(buildFormData(validVendorPayload({ email: "bad" }), requiredFiles()));
    assert.doesNotMatch(JSON.stringify(res.body), /\bat \w|stack|node_modules/);
  });
});

/* ================= B1: bounded body reading ================= */

const MAX_REQUEST_BYTES = 12 * 300 * 1024 + 512 * 1024;

/** A streamed body with no Content-Length, like a chunked upload. Counts chunks pulled. */
function streamedRequest(totalBytes: number, chunkBytes = 64 * 1024, contentType = "multipart/form-data; boundary=x") {
  const stats = { pulled: 0, cancelled: false };
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) return controller.close();
      const size = Math.min(chunkBytes, totalBytes - sent);
      sent += size;
      stats.pulled++;
      controller.enqueue(new Uint8Array(size));
    },
    cancel() {
      stats.cancelled = true;
    },
  });
  const request = new Request(URL, {
    method: "POST",
    body: stream,
    headers: { "content-type": contentType },
    // @ts-expect-error -- Node's fetch requires duplex for streamed bodies.
    duplex: "half",
  });
  return { request, stats };
}

describe("POST /api/vendors/register: B1 request-size protection", () => {
  it("rejects a streamed (chunked, no Content-Length) body over the limit with 413 and stops reading", async () => {
    const total = 50 * 1024 * 1024; // 50 MB
    const { request, stats } = streamedRequest(total);
    assert.equal(request.headers.get("content-length"), null);
    const { result } = await captureLogs(async () => {
      const response = await POST(request);
      return { status: response.status, body: await response.json() };
    });
    assert.equal(result.status, 413);
    assert.equal(result.body.code, "PAYLOAD_TOO_LARGE");
    const maxChunks = Math.ceil(MAX_REQUEST_BYTES / (64 * 1024)) + 1;
    assert.ok(stats.pulled <= maxChunks + 2, `pulled ${stats.pulled} chunks; limit is about ${maxChunks}`);
    assert.ok(stats.pulled < total / (64 * 1024), "did not read the whole body");
    assert.equal(stats.cancelled, true, "stream cancelled once the limit was exceeded");
  });

  it("accepts a streamed body just under the limit (then fails multipart parsing, not the size check)", async () => {
    const { request } = streamedRequest(MAX_REQUEST_BYTES - 1024);
    const { result } = await captureLogs(async () => {
      const response = await POST(request);
      return { status: response.status, body: await response.json() };
    });
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "INVALID_PAYLOAD");
  });

  it("enforces the limit on bytes received even when Content-Length understates the body", async () => {
    const { request } = streamedRequest(MAX_REQUEST_BYTES + 256 * 1024);
    const lying = new Request(request, { headers: { "content-type": "multipart/form-data; boundary=x", "content-length": "100" } });
    const { result } = await captureLogs(async () => {
      const response = await POST(lying);
      return { status: response.status, body: await response.json() };
    });
    assert.equal(result.status, 413);
  });

  it("parses a legitimate streamed multipart submission through the bounded reader", async () => {
    const formData = buildFormData(validVendorPayload({ email: "bad" }), requiredFiles());
    const encoded = new Response(formData);
    const contentType = encoded.headers.get("content-type")!;
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(bytes.slice(offset, offset + 4096));
        offset += 4096;
      },
    });
    // @ts-expect-error -- Node's fetch requires duplex for streamed bodies.
    const request = new Request(URL, { method: "POST", body: stream, headers: { "content-type": contentType }, duplex: "half" });
    const { result } = await captureLogs(async () => {
      const response = await POST(request);
      return { status: response.status, body: await response.json() };
    });
    // Reaches schema validation, proving the multipart body was parsed intact.
    assert.equal(result.status, 400);
    assert.equal(result.body.code, "VALIDATION_FAILED");
    assert.ok(result.body.fieldErrors.email);
  });
});
