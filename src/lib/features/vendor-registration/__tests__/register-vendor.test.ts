import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RECONCILIATION, registerVendor } from "../services/vendor.service";
import {
  SIGNATURES,
  TEST_EMAIL,
  adminShutdownError,
  buildFormData,
  connectionClosedError,
  foreignKeyError,
  captureLogs,
  createFakeDeps,
  makeFile,
  otherUniqueError,
  requiredFiles,
  unreachableError,
  validPdf,
  validVendorPayload,
} from "./fixtures";

const MAX = 300 * 1024;

describe("registerVendor: success", () => {
  it("registers a vendor with valid PDF, JPG and PNG documents", async () => {
    const fake = createFakeDeps();
    const result = await registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps);

    assert.equal(result.success, true);
    assert.equal(result.status, 201);
    assert.equal(fake.uploads.length, 3);
    assert.equal(fake.destroyed.length, 0);
    assert.equal(fake.saved.length, 1);
    assert.deepEqual(
      fake.saved[0].documents.map((doc) => doc.documentType).sort(),
      ["CANCELLED_CHEQUE", "DECLARATION_FORM", "PAN_CARD"],
    );
  });

  it("accepts uppercase extensions and a generic MIME type (the production failure)", async () => {
    const fake = createFakeDeps();
    const files = {
      PAN_CARD: makeFile(SIGNATURES.pdf, "PAN.PDF", "application/octet-stream"),
      CANCELLED_CHEQUE: makeFile(SIGNATURES.jpeg, "CHEQUE.JPEG", ""),
      DECLARATION_FORM: makeFile(SIGNATURES.png, "DECL.PNG", "image/png"),
    };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 201);
  });

  it("accepts documents of exactly 300 KB", async () => {
    const fake = createFakeDeps();
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", MAX) };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 201);
  });

  it("stores the normalised phone number and email", async () => {
    const fake = createFakeDeps();
    const payload = validVendorPayload({
      email: "Test-Vendor@Example.TEST",
      registeredAddress: { address: "1 Test Street", pin: "781001", contactNumber: "+91 98765 43210" },
    });
    await registerVendor(buildFormData(payload, requiredFiles()), fake.deps);
    assert.equal(fake.saved[0].data.email, TEST_EMAIL);
    assert.equal(fake.saved[0].data.registeredAddress.contactNumber, "9876543210");
  });

  it("registers a GST and MSME vendor with both certificates", async () => {
    const fake = createFakeDeps();
    const payload = validVendorPayload({
      taxDetails: {
        panNumber: "ABCDE1234F",
        gstApplicable: true,
        gstRegistrationType: "registered",
        gstNumber: "18ABCDE1234F1Z5",
        msmeApplicable: true,
        msmeNumber: "UDYAM-AS-00-0000000",
        msmeType: "micro",
        msmeClass: "trading",
      },
    });
    const files = {
      ...requiredFiles(),
      GST_CERTIFICATE: validPdf("gst.pdf"),
      MSME_CERTIFICATE: validPdf("msme.pdf"),
    };
    const result = await registerVendor(buildFormData(payload, files), fake.deps);
    assert.equal(result.status, 201);
    assert.equal(fake.uploads.length, 5);
  });
});

describe("registerVendor: invalid input is rejected before any upload", () => {
  it("returns 400 VALIDATION_FAILED with field errors", async () => {
    const fake = createFakeDeps();
    const result = await registerVendor(
      buildFormData(validVendorPayload({ email: "nope" }), requiredFiles()),
      fake.deps,
    );
    assert.equal(result.status, 400);
    assert.equal(!result.success && result.code, "VALIDATION_FAILED");
    assert.equal(!result.success && result.fieldErrors?.email, "Enter a valid email address");
    assert.equal(fake.uploads.length, 0);
  });

  it("returns 400 INVALID_PAYLOAD for missing or malformed vendorData", async () => {
    const fake = createFakeDeps();
    const missing = await registerVendor(new FormData(), fake.deps);
    assert.equal(missing.status, 400);
    assert.equal(!missing.success && missing.code, "INVALID_PAYLOAD");

    const malformed = new FormData();
    malformed.append("vendorData", "{not json");
    const bad = await registerVendor(malformed, fake.deps);
    assert.equal(!bad.success && bad.code, "INVALID_PAYLOAD");
  });

  it("returns 400 MISSING_DOCUMENTS naming each missing document", async () => {
    const fake = createFakeDeps();
    const result = await registerVendor(
      buildFormData(validVendorPayload(), { PAN_CARD: validPdf() }),
      fake.deps,
    );
    assert.equal(result.status, 400);
    assert.ok(!result.success);
    assert.equal(result.code, "MISSING_DOCUMENTS");
    assert.deepEqual(result.missingDocuments, ["CANCELLED_CHEQUE", "DECLARATION_FORM"]);
    assert.equal(result.fieldErrors?.CANCELLED_CHEQUE, "Cancelled Cheque is required.");
    assert.equal(fake.uploads.length, 0);
  });

  it("requires the GST certificate when GST applies", async () => {
    const fake = createFakeDeps();
    const payload = validVendorPayload({
      taxDetails: {
        panNumber: "ABCDE1234F",
        gstApplicable: true,
        gstRegistrationType: "registered",
        gstNumber: "18ABCDE1234F1Z5",
        msmeApplicable: false,
      },
    });
    const result = await registerVendor(buildFormData(payload, requiredFiles()), fake.deps);
    assert.ok(!result.success);
    assert.deepEqual(result.missingDocuments, ["GST_CERTIFICATE"]);
  });

  it("requires the MSME certificate when MSME applies", async () => {
    const fake = createFakeDeps();
    const payload = validVendorPayload({
      taxDetails: {
        panNumber: "ABCDE1234F",
        gstApplicable: false,
        msmeApplicable: true,
        msmeNumber: "UDYAM-AS-00-0000000",
        msmeType: "small",
        msmeClass: "service",
      },
    });
    const result = await registerVendor(buildFormData(payload, requiredFiles()), fake.deps);
    assert.ok(!result.success);
    assert.deepEqual(result.missingDocuments, ["MSME_CERTIFICATE"]);
  });

  it("returns 422 INVALID_DOCUMENT for a mismatched signature, with a document-specific message", async () => {
    const fake = createFakeDeps();
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.exe, "pan.pdf", "application/pdf") };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 422);
    assert.ok(!result.success);
    assert.equal(result.code, "INVALID_DOCUMENT");
    assert.match(result.fieldErrors?.PAN_CARD ?? "", /^PAN Card doesn't appear to be a valid PDF file/);
    assert.equal(fake.uploads.length, 0);
  });

  it("validates every document before uploading any (bad file in the last slot)", async () => {
    const fake = createFakeDeps();
    const payload = validVendorPayload({
      documentFlags: { ...validVendorPayload().documentFlags, hasClraRegistration: true },
    });
    const files = { ...requiredFiles(), CLRA_REGISTRATION: makeFile(SIGNATURES.svg, "clra.svg", "image/svg+xml") };
    const result = await registerVendor(buildFormData(payload, files), fake.deps);
    assert.equal(result.status, 422);
    assert.equal(fake.uploads.length, 0);
    assert.equal(fake.destroyed.length, 0);
  });

  it("rejects unsupported formats and empty files", async () => {
    for (const bad of [
      makeFile(SIGNATURES.docx, "pan.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
      makeFile(SIGNATURES.exe, "pan.exe", "application/x-msdownload"),
      new File([], "pan.pdf", { type: "application/pdf" }),
    ]) {
      const fake = createFakeDeps();
      const result = await registerVendor(
        buildFormData(validVendorPayload(), { ...requiredFiles(), PAN_CARD: bad }),
        fake.deps,
      );
      assert.equal(result.status, 422, bad.name);
      assert.equal(fake.uploads.length, 0);
    }
  });

  it("returns 413 DOCUMENT_TOO_LARGE when the only problem is size", async () => {
    const fake = createFakeDeps();
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", MAX + 1) };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 413);
    assert.ok(!result.success);
    assert.equal(result.code, "DOCUMENT_TOO_LARGE");
    assert.equal(result.fieldErrors?.PAN_CARD, "PAN Card exceeds the 300 KB limit.");
    assert.equal(fake.uploads.length, 0);
  });

  it("returns 422 when size and format problems are mixed, reporting both", async () => {
    const fake = createFakeDeps();
    const files = {
      ...requiredFiles(),
      PAN_CARD: makeFile(SIGNATURES.pdf, "pan.pdf", "application/pdf", MAX + 1),
      CANCELLED_CHEQUE: makeFile(SIGNATURES.svg, "cheque.png", "image/png"),
    };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 422);
    assert.ok(!result.success);
    assert.ok(result.fieldErrors?.PAN_CARD);
    assert.ok(result.fieldErrors?.CANCELLED_CHEQUE);
  });

  it("rejects more than one file for the same document", async () => {
    const fake = createFakeDeps();
    const files = { ...requiredFiles(), PAN_CARD: [validPdf("a.pdf"), validPdf("b.pdf")] };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.equal(result.status, 422);
    assert.equal(fake.uploads.length, 0);
  });
});

describe("registerVendor: duplicates", () => {
  it("returns 409 when the email already exists (case-insensitive lookup)", async () => {
    const fake = createFakeDeps({ existingEmails: [TEST_EMAIL] });
    const payload = validVendorPayload({ email: "TEST-VENDOR@EXAMPLE.TEST" });
    const result = await registerVendor(buildFormData(payload, requiredFiles()), fake.deps);
    assert.equal(result.status, 409);
    assert.ok(!result.success);
    assert.equal(result.code, "DUPLICATE_VENDOR");
    assert.equal(result.fieldErrors?.email, "A vendor with this email is already registered.");
    assert.equal(fake.uploads.length, 0);
  });

  it("handles concurrent duplicate submissions: one 201, one 409, loser's uploads removed", async () => {
    const fake = createFakeDeps({ uploadDelayMs: 5 });
    const submit = () => registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps);

    const results = await Promise.all([submit(), submit()]);

    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(fake.saved.length, 1);
    assert.equal(fake.uploads.length, 6);
    assert.equal(fake.destroyed.length, 3);

    const keptFolder = `aahii/vendor-request/${fake.saved[0].vendorId}/`;
    assert.ok(fake.destroyed.every((id) => !id.startsWith(keptFolder)));
  });

  it("treats an unrelated unique constraint failure as a 500, not a duplicate", async () => {
    const fake = createFakeDeps({ saveError: otherUniqueError() });
    const { result } = await captureLogs(() =>
      registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps),
    );
    assert.equal(result.status, 500);
    assert.equal(!result.success && result.code, "INTERNAL_ERROR");
    assert.equal(fake.destroyed.length, 3);
  });
});

describe("registerVendor: B5 multipart validation", () => {
  it("rejects duplicate vendorData fields with 400", async () => {
    const fake = createFakeDeps();
    const formData = buildFormData(validVendorPayload(), requiredFiles());
    formData.append("vendorData", JSON.stringify(validVendorPayload({ email: "other@example.test" })));
    const result = await registerVendor(formData, fake.deps);
    assert.equal(result.status, 400);
    assert.ok(!result.success);
    assert.equal(result.code, "INVALID_PAYLOAD");
    assert.equal(fake.uploads.length, 0);
  });

  it("rejects a vendorData field sent as a file", async () => {
    const fake = createFakeDeps();
    const formData = new FormData();
    formData.append("vendorData", new File([JSON.stringify(validVendorPayload())], "data.json"));
    const result = await registerVendor(formData, fake.deps);
    assert.equal(result.status, 400);
    assert.equal(!result.success && result.code, "INVALID_PAYLOAD");
  });

  it("reports machine-readable document issue codes", async () => {
    const fake = createFakeDeps();
    const files = {
      ...requiredFiles(),
      PAN_CARD: makeFile(SIGNATURES.exe, "pan.pdf", "application/pdf"),
      CANCELLED_CHEQUE: [validPdf("a.pdf"), validPdf("b.pdf")],
    };
    const result = await registerVendor(buildFormData(validVendorPayload(), files), fake.deps);
    assert.ok(!result.success);
    assert.deepEqual(result.documentIssues, {
      PAN_CARD: "FILE_SIGNATURE_MISMATCH",
      CANCELLED_CHEQUE: "MULTIPLE_FILES",
    });
  });
});

describe("registerVendor: infrastructure failures before the save", () => {
  it("returns 503 when the database is unreachable during the duplicate check, before any upload", async () => {
    const fake = createFakeDeps({ findError: unreachableError() });
    const { result } = await captureLogs(() =>
      registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps),
    );
    assert.equal(result.status, 503);
    assert.equal(!result.success && result.code, "SERVICE_UNAVAILABLE");
    assert.equal(fake.uploads.length, 0);
  });

  it("returns 500 DOCUMENT_UPLOAD_FAILED and removes earlier uploads when Cloudinary fails", async () => {
    const fake = createFakeDeps({ failUploadAt: 2 });
    const { result } = await captureLogs(() =>
      registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps),
    );
    assert.equal(result.status, 500);
    assert.equal(!result.success && result.code, "DOCUMENT_UPLOAD_FAILED");
    assert.equal(fake.uploads.length, 2);
    assert.deepEqual([...fake.destroyed].sort(), [...fake.uploads].sort());
    assert.equal(fake.saved.length, 0);
    assert.equal(fake.findRegistrationCalls, 0);
  });
});

describe("registerVendor: B3 uncertain commit outcomes", () => {
  const submit = (fake: ReturnType<typeof createFakeDeps>) =>
    captureLogs(() => registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps));

  it("1. commit succeeded but confirmation was lost: confirms by read-back, returns 201, keeps documents", async () => {
    const fake = createFakeDeps({ commitThenThrow: connectionClosedError() });
    const { result, logs } = await submit(fake);
    assert.equal(result.status, 201);
    assert.ok(result.success);
    assert.equal(result.vendorId, fake.saved[0].vendorId);
    assert.equal(fake.destroyed.length, 0);
    assert.equal(fake.findRegistrationCalls, 1);
    assert.match(logs, /confirmed by reconciliation/);
  });

  it("1b. same, when PostgreSQL terminated the connection (SQLSTATE 57P01)", async () => {
    const fake = createFakeDeps({ commitThenThrow: adminShutdownError() });
    const { result } = await submit(fake);
    assert.equal(result.status, 201);
    assert.equal(fake.destroyed.length, 0);
  });

  it("2. transaction conclusively rolled back (constraint error): removes documents, no reconciliation", async () => {
    const fake = createFakeDeps({ saveError: foreignKeyError() });
    const { result } = await submit(fake);
    assert.equal(result.status, 500);
    assert.equal(!result.success && result.code, "INTERNAL_ERROR");
    assert.deepEqual([...fake.destroyed].sort(), [...fake.uploads].sort());
    assert.equal(fake.findRegistrationCalls, 0);
  });

  it("2b. other unique-constraint rollback: removes documents, returns 500 (not a duplicate)", async () => {
    const fake = createFakeDeps({ saveError: otherUniqueError() });
    const { result } = await submit(fake);
    assert.equal(result.status, 500);
    assert.equal(fake.destroyed.length, 3);
  });

  it("3. database unavailable during reconciliation: keeps documents, returns REGISTRATION_UNCONFIRMED with a reference", async () => {
    const fake = createFakeDeps({
      saveError: adminShutdownError(),
      findRegistrationError: unreachableError(),
    });
    const { result, logs } = await submit(fake);
    assert.equal(result.status, 503);
    assert.ok(!result.success);
    assert.equal(result.code, "REGISTRATION_UNCONFIRMED");
    assert.match(result.reference ?? "", /^[0-9A-F]{8}$/);
    assert.equal(fake.destroyed.length, 0, "documents must be retained");
    assert.equal(fake.findRegistrationCalls, RECONCILIATION.delaysMs.length, "bounded attempts");
    assert.match(logs, /outcome unconfirmed, documents retained/);
    assert.doesNotMatch(logs, /test-vendor@|ABCDE1234F|9876543210|Synthetic Test Supplies/);
    assert.doesNotMatch(result.message, /try again/i);
  });

  it("4. an unrelated vendor now holds the email: our attempt can't commit, removes documents, returns 409", async () => {
    const fake = createFakeDeps({ otherVendorTakesEmailThenThrow: connectionClosedError() });
    const { result } = await submit(fake);
    assert.equal(result.status, 409);
    assert.equal(!result.success && result.code, "DUPLICATE_VENDOR");
    assert.deepEqual([...fake.destroyed].sort(), [...fake.uploads].sort());
    assert.equal(fake.saved.length, 0);
  });

  it("4b. a record with this id but different documents is never reported as success", async () => {
    const fake = createFakeDeps({ commitThenThrow: connectionClosedError(), readBackMismatch: true });
    const { result } = await submit(fake);
    assert.equal(result.status, 503);
    assert.equal(!result.success && result.code, "REGISTRATION_UNCONFIRMED");
    assert.equal(fake.destroyed.length, 0);
  });

  it("5. Cloudinary cleanup failure after a conclusive rollback is logged without affecting the response", async () => {
    const fake = createFakeDeps({ saveError: foreignKeyError(), destroyError: new Error("Synthetic Cloudinary outage") });
    const { result, logs } = await submit(fake);
    assert.equal(result.status, 500);
    assert.equal(!result.success && result.code, "INTERNAL_ERROR");
    assert.equal((logs.match(/cleanup failed/g) ?? []).length, 3);
    assert.match(logs, /aahii\/vendor-request\//);
    assert.doesNotMatch(logs, /test-vendor@|ABCDE1234F|9876543210/);
  });

  it("6. normal registration does not reconcile or delete anything", async () => {
    const fake = createFakeDeps();
    const { result } = await submit(fake);
    assert.equal(result.status, 201);
    assert.equal(fake.findRegistrationCalls, 0);
    assert.equal(fake.destroyed.length, 0);
  });

  it("not found after every bounded attempt: keeps documents rather than assuming a rollback", async () => {
    const fake = createFakeDeps({ saveError: connectionClosedError() });
    const { result } = await submit(fake);
    assert.equal(result.status, 503);
    assert.equal(!result.success && result.code, "REGISTRATION_UNCONFIRMED");
    assert.equal(fake.destroyed.length, 0);
    assert.equal(fake.findRegistrationCalls, 3);
    assert.deepEqual(fake.waits.filter((ms) => ms !== RECONCILIATION.attemptTimeoutMs), [1000, 2000]);
  });

  it("an unknown (non-database) error during save is treated as uncertain, without leaking details", async () => {
    const fake = createFakeDeps({ saveError: new Error("Synthetic bug at /srv/internal/path") });
    const { result } = await submit(fake);
    assert.equal(result.status, 503);
    assert.ok(!result.success);
    assert.equal(result.code, "REGISTRATION_UNCONFIRMED");
    assert.equal(fake.destroyed.length, 0);
    assert.doesNotMatch(JSON.stringify(result), /Synthetic bug|\/srv\/|stack/i);
  });

  it("a hung read-back is bounded by the per-attempt timeout", async () => {
    const fake = createFakeDeps({ saveError: connectionClosedError(), findRegistrationHangs: true });
    const { result } = await submit(fake);
    assert.equal(!result.success && result.code, "REGISTRATION_UNCONFIRMED");
    assert.equal(fake.findRegistrationCalls, 3);
    assert.equal(fake.waits.filter((ms) => ms === RECONCILIATION.attemptTimeoutMs).length, 3);
    assert.equal(fake.destroyed.length, 0);
  });
});

describe("registerVendor: logging", () => {
  it("logs document rejections without filenames or vendor details", async () => {
    const fake = createFakeDeps();
    const files = { ...requiredFiles(), PAN_CARD: makeFile(SIGNATURES.exe, "Test-Person-PAN.pdf", "application/pdf") };
    const { logs } = await captureLogs(() =>
      registerVendor(buildFormData(validVendorPayload(), files), fake.deps),
    );
    assert.match(logs, /documents rejected/);
    assert.match(logs, /FILE_SIGNATURE_MISMATCH/);
    assert.doesNotMatch(logs, /Test-Person|test-vendor@|ABCDE1234F|9876543210/);
  });

  it("logs save failures with a reference and no vendor details", async () => {
    const fake = createFakeDeps({ saveError: adminShutdownError() });
    const { logs } = await captureLogs(() =>
      registerVendor(buildFormData(validVendorPayload(), requiredFiles()), fake.deps),
    );
    assert.match(logs, /commit outcome uncertain/);
    assert.match(logs, /reference/);
    assert.doesNotMatch(logs, /test-vendor@|ABCDE1234F|9876543210|Synthetic Test Supplies/);
  });
});
