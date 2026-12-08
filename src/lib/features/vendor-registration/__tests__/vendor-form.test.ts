import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NETWORK_MESSAGE,
  SUBMIT_TIMEOUT_MS,
  TIMEOUT_MESSAGE,
  buildVendorPayload,
  createInitialVendorForm,
  parseRegistrationError,
  toInlineFieldKey,
  validateVendorForm,
  type VendorFormState,
} from "../utils/vendor-form";
import { vendorSchema } from "../validations/vendor";

function filledForm(): VendorFormState {
  const form = createInitialVendorForm();
  form.category = ["trader"];
  form.entityName = "Synthetic Test Supplies";
  form.email = "test-vendor@example.test";
  form.registeredAddress = { address: "1 Test Street", pin: " 781001 ", contactNumber: "+91 98765 43210" };
  form.taxDetails.panNumber = "ABCDE1234F";
  form.businessDetails.establishmentType = "proprietorship";
  form.businessDetails.keyProductsStr = "Test Gloves, Test Gowns";
  form.businessDetails.specificProductsStr = "Test Masks";
  form.applicant = { applicantName: "Test Applicant", authorisedPerson: "Test Signatory" };
  return form;
}

const allRequiredFiles = { PAN_CARD: {}, CANCELLED_CHEQUE: {}, DECLARATION_FORM: {} };

describe("buildVendorPayload", () => {
  it("produces a payload the server schema accepts", () => {
    const payload = buildVendorPayload(filledForm());
    const parsed = vendorSchema.safeParse(payload);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
  });

  it("splits product lists and drops UI-only keys", () => {
    const payload = buildVendorPayload(filledForm()) as { businessDetails: Record<string, unknown> };
    assert.deepEqual(payload.businessDetails.keyProducts, ["Test Gloves", "Test Gowns"]);
    assert.equal("keyProductsStr" in payload.businessDetails, false);
  });

  it("sends relation details only when a relationship is declared", () => {
    const form = filledForm();
    form.businessDetails.relationDetails = "Former test supplier";
    let payload = buildVendorPayload(form) as { businessDetails: Record<string, unknown> };
    assert.equal("relationDetails" in payload.businessDetails, false);

    form.businessDetails.hasRelationWithAGIHF = true;
    payload = buildVendorPayload(form) as { businessDetails: Record<string, unknown> };
    assert.equal(payload.businessDetails.relationDetails, "Former test supplier");
  });

  it("omits GST and MSME fields when not applicable", () => {
    const payload = buildVendorPayload(filledForm()) as { taxDetails: Record<string, unknown> };
    assert.equal("gstNumber" in payload.taxDetails, false);
    assert.equal("msmeClass" in payload.taxDetails, false);
  });
});

describe("validateVendorForm (client-side, same rules as the server)", () => {
  it("passes a complete form", () => {
    const result = validateVendorForm(filledForm(), allRequiredFiles);
    assert.deepEqual(result.fieldErrors, {});
    assert.deepEqual(result.documentErrors, {});
  });

  it("flags missing GST and MSME certificates when applicable", () => {
    const form = filledForm();
    Object.assign(form.taxDetails, {
      gstApplicable: true,
      gstRegistrationType: "registered",
      gstNumber: "18ABCDE1234F1Z5",
      msmeApplicable: true,
      msmeNumber: "UDYAM-AS-00-0000000",
      msmeType: "micro",
      msmeClass: "trading",
    });
    const result = validateVendorForm(form, allRequiredFiles);
    assert.deepEqual(result.fieldErrors, {});
    assert.equal(result.documentErrors.GST_CERTIFICATE, "GST Certificate is required.");
    assert.equal(result.documentErrors.MSME_CERTIFICATE, "MSME Certificate is required.");
  });

  it("flags missing relation details inline", () => {
    const form = filledForm();
    form.businessDetails.hasRelationWithAGIHF = true;
    const result = validateVendorForm(form, allRequiredFiles);
    assert.equal(result.fieldErrors["businessDetails.relationDetails"], "Relation details required");
  });

  it("flags an invalid phone number inline", () => {
    const form = filledForm();
    form.registeredAddress.contactNumber = "12345";
    const result = validateVendorForm(form, allRequiredFiles);
    assert.match(result.fieldErrors["registeredAddress.contactNumber"], /10-digit Indian mobile/);
  });
});

describe("parseRegistrationError (F4: code-based, never shows server text)", () => {
  it("maps document issue codes to the form's own messages and marks documents for reselection", () => {
    const parsed = parseRegistrationError(422, {
      success: false,
      code: "INVALID_DOCUMENT",
      message: "anything the server says",
      fieldErrors: { PAN_CARD: "server wording", "registeredAddress.pin": "server wording" },
      documentIssues: { PAN_CARD: "FILE_SIGNATURE_MISMATCH" },
    });
    assert.equal(parsed.kind, "fields");
    assert.equal(parsed.documentErrors.PAN_CARD, "PAN Card doesn't match its file type. Please upload the original PDF, JPG, JPEG or PNG document.");
    assert.equal(parsed.fieldErrors["registeredAddress.pin"], "Enter a valid 6-digit PIN code.");
    assert.deepEqual(parsed.rejectedDocuments, ["PAN_CARD"]);
    assert.doesNotMatch(JSON.stringify(parsed), /server wording|anything the server says/);
  });

  it("never displays the server message, even for a 500 containing internals", () => {
    const parsed = parseRegistrationError(500, {
      success: false,
      message: "Invalid `prisma.vendor.create()` invocation at /srv/app/.next/server/chunks/x.js",
    });
    assert.equal(parsed.kind, "notice");
    assert.equal(parsed.message, "Something went wrong while submitting your registration. Please try again.");
  });

  it("ignores server text in field errors and uses the form's wording", () => {
    const parsed = parseRegistrationError(400, {
      code: "VALIDATION_FAILED",
      message: "x",
      fieldErrors: { email: "<script>alert(1)</script>", "businessDetails.keyProducts.0": "Too short" },
    });
    assert.equal(parsed.fieldErrors.email, "Enter a valid email address.");
    assert.equal(parsed.fieldErrors["businessDetails.keyProducts"], "Enter at least one key product (2 or more characters each).");
    assert.doesNotMatch(JSON.stringify(parsed), /script|Too short/);
  });

  it("reports unknown field keys as a generic banner detail", () => {
    const parsed = parseRegistrationError(400, { code: "VALIDATION_FAILED", fieldErrors: { "x.y": "?" } });
    assert.deepEqual(parsed.fieldErrors, {});
    assert.equal(parsed.details.length, 1);
    assert.equal(parsed.kind, "notice");
  });

  it("turns missingDocuments into document errors", () => {
    const parsed = parseRegistrationError(400, {
      code: "MISSING_DOCUMENTS",
      missingDocuments: ["GST_CERTIFICATE", "NOT_A_DOC"],
    });
    assert.deepEqual(parsed.documentErrors, { GST_CERTIFICATE: "GST Certificate is required." });
  });

  it("puts the duplicate message on the email field", () => {
    const parsed = parseRegistrationError(409, { code: "DUPLICATE_VENDOR", fieldErrors: { email: "x" } });
    assert.equal(parsed.fieldErrors.email, "A vendor with this email is already registered.");
    assert.equal(parsed.kind, "fields");
  });

  it("explains an unconfirmed outcome without encouraging an immediate retry, with a validated reference", () => {
    const parsed = parseRegistrationError(503, { code: "REGISTRATION_UNCONFIRMED", reference: "1A2B3C4D" });
    assert.match(parsed.message, /couldn't confirm whether your registration was saved/);
    assert.match(parsed.message, /don't submit again straight away/);
    assert.match(parsed.message, /Reference: 1A2B3C4D\./);
    const bad = parseRegistrationError(503, { code: "REGISTRATION_UNCONFIRMED", reference: "<img src=x>" });
    assert.doesNotMatch(bad.message, /Reference|img/);
  });

  it("treats proxy 502/504 pages as an unconfirmed outcome and other non-JSON bodies by status", () => {
    assert.match(parseRegistrationError(502, "<html>").message, /couldn't confirm/);
    assert.match(parseRegistrationError(504, null).message, /couldn't confirm/);
    assert.match(parseRegistrationError(413, null).message, /too large/);
    assert.match(parseRegistrationError(503, undefined).message, /temporarily unavailable/);
    assert.match(parseRegistrationError(418, undefined).message, /Something went wrong/);
  });

  it("ignores unrecognised codes and issue values", () => {
    const parsed = parseRegistrationError(400, {
      code: "SOMETHING_NEW",
      documentIssues: { PAN_CARD: "BOGUS", NOT_A_DOC: "MISSING" },
    });
    assert.equal(parsed.message, "Please review the form and try again.");
    assert.deepEqual(parsed.documentErrors, {});
  });

  it("maps array item errors onto the list's input", () => {
    assert.equal(toInlineFieldKey("businessDetails.keyProducts.0"), "businessDetails.keyProducts");
    assert.equal(toInlineFieldKey("email"), "email");
  });
});

describe("timeout and network messages (F5)", () => {
  it("uses a 60-second timeout and explains the outcome may be unconfirmed", () => {
    assert.equal(SUBMIT_TIMEOUT_MS, 60_000);
    assert.match(TIMEOUT_MESSAGE, /60 seconds/);
    assert.match(TIMEOUT_MESSAGE, /can't confirm whether your registration was saved/);
    assert.match(NETWORK_MESSAGE, /may already have been received/);
  });
});
