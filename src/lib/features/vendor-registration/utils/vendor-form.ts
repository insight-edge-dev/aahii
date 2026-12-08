import { toVendorFieldErrors, vendorSchema } from "../validations/vendor";
import {
  VENDOR_DOCUMENT_LABELS,
  documentIssueMessage,
  getRequiredDocuments,
  isDocumentIssueCode,
  isVendorDocumentKey,
  type DocumentFlagKey,
  type VendorDocumentKey,
} from "../validations/documents";
import type { VendorRegistrationErrorCode } from "../types";

/* ================= FORM STATE ================= */

export interface Address {
  address: string;
  pin: string;
  contactNumber: string;
}

export interface VendorFormState {
  category: string[];
  entityName: string;
  email: string;
  website: string;
  registeredAddress: Address;
  communicationAddress: Address & { sameAsRegistered: boolean };
  taxDetails: {
    panNumber: string;
    cinNumber: string;
    gstApplicable: boolean;
    gstRegistrationType: string;
    gstNumber: string;
    msmeApplicable: boolean;
    msmeNumber: string;
    msmeType: string;
    msmeClass: string;
  };
  businessDetails: {
    establishmentType: string;
    keyProductsStr: string; // comma separated in the UI, split on submit
    specificProductsStr: string; // comma separated in the UI, split on submit
    hasRelationWithAGIHF: boolean;
    relationDetails: string;
  };
  documentFlags: Record<DocumentFlagKey, boolean>;
  applicant: {
    applicantName: string;
    authorisedPerson: string;
  };
}

export function createInitialVendorForm(): VendorFormState {
  return {
    category: [],
    entityName: "",
    email: "",
    website: "",
    registeredAddress: { address: "", pin: "", contactNumber: "" },
    communicationAddress: { sameAsRegistered: true, address: "", pin: "", contactNumber: "" },
    taxDetails: {
      panNumber: "",
      cinNumber: "",
      gstApplicable: false,
      gstRegistrationType: "",
      gstNumber: "",
      msmeApplicable: false,
      msmeNumber: "",
      msmeType: "",
      msmeClass: "",
    },
    businessDetails: {
      establishmentType: "",
      keyProductsStr: "",
      specificProductsStr: "",
      hasRelationWithAGIHF: false,
      relationDetails: "",
    },
    documentFlags: {
      hasAuthorizationCertificate: false,
      hasTradeLicense: false,
      hasItrYear1: false,
      hasItrYear2: false,
      hasPfRegistration: false,
      hasEsicRegistration: false,
      hasClraRegistration: false,
    },
    applicant: { applicantName: "", authorisedPerson: "" },
  };
}

/* ================= PAYLOAD ================= */

const splitList = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

/** Shapes the form state into the JSON the registration API expects. */
export function buildVendorPayload(form: VendorFormState): Record<string, unknown> {
  const { keyProductsStr, specificProductsStr, relationDetails, ...business } =
    form.businessDetails;

  const tax: Record<string, unknown> = { ...form.taxDetails };
  if (!form.taxDetails.gstApplicable) {
    delete tax.gstRegistrationType;
    delete tax.gstNumber;
  }
  if (!form.taxDetails.msmeApplicable) {
    delete tax.msmeNumber;
    delete tax.msmeType;
    delete tax.msmeClass;
  }
  if (!form.taxDetails.cinNumber.trim()) delete tax.cinNumber;

  const payload: Record<string, unknown> = {
    category: [...form.category],
    entityName: form.entityName.trim(),
    email: form.email.trim(),
    registeredAddress: {
      ...form.registeredAddress,
      pin: form.registeredAddress.pin.trim(),
    },
    communicationAddress: form.communicationAddress.sameAsRegistered
      ? { ...form.communicationAddress }
      : { ...form.communicationAddress, pin: form.communicationAddress.pin.trim() },
    taxDetails: tax,
    businessDetails: {
      ...business,
      keyProducts: splitList(keyProductsStr),
      specificProducts: splitList(specificProductsStr),
      ...(business.hasRelationWithAGIHF && relationDetails.trim()
        ? { relationDetails: relationDetails.trim() }
        : {}),
    },
    applicant: { ...form.applicant },
    documentFlags: { ...form.documentFlags },
  };

  if (form.website.trim()) payload.website = form.website.trim();

  return payload;
}

/* ================= CLIENT VALIDATION ================= */

export type FormErrors = {
  fieldErrors: Record<string, string>;
  documentErrors: Record<string, string>;
};

/**
 * Runs the same schema and document requirements as the server, so most
 * problems are shown before anything is uploaded.
 */
export function validateVendorForm(
  form: VendorFormState,
  files: Record<string, unknown>,
): FormErrors & { payload: Record<string, unknown> } {
  const payload = buildVendorPayload(form);
  const parsed = vendorSchema.safeParse(payload);
  const fieldErrors = parsed.success ? {} : toVendorFieldErrors(parsed.error);

  const documentErrors: Record<string, string> = {};
  for (const key of getRequiredDocuments(form)) {
    if (!files[key]) documentErrors[key] = `${VENDOR_DOCUMENT_LABELS[key]} is required.`;
  }

  return { payload, fieldErrors, documentErrors };
}

/* ================= SERVER ERRORS ================= */

/** How long the form waits for the API before giving up. */
export const SUBMIT_TIMEOUT_MS = 60_000;

const UNCONFIRMED_GUIDANCE =
  "Please don't submit again straight away. Wait a few minutes, then submit once more with the same email address. If it says the email is already registered, your registration was received.";

export const TIMEOUT_MESSAGE = `We didn't receive a response within 60 seconds, so we can't confirm whether your registration was saved. ${UNCONFIRMED_GUIDANCE}`;

export const NETWORK_MESSAGE =
  "We couldn't reach the server. Please check your internet connection. If the connection dropped after you pressed Submit, your registration may already have been received, so wait a few minutes before submitting again. Your details have been kept.";

const GENERIC_FAILURE =
  "Something went wrong while submitting your registration. Please try again.";

/**
 * Banner text per API error code. The form never displays the server's own
 * `message`, so unexpected server or proxy text can't reach the user.
 */
const CODE_MESSAGES: Record<VendorRegistrationErrorCode, string> = {
  INVALID_PAYLOAD: "We couldn't read your submission. Please refresh the page and try again.",
  VALIDATION_FAILED: "Please correct the highlighted fields.",
  MISSING_DOCUMENTS: "Please upload all required documents.",
  INVALID_DOCUMENT:
    "One or more documents are not valid PDF, JPG, JPEG or PNG files. Please choose them again.",
  DOCUMENT_TOO_LARGE: "One or more documents exceed the 300 KB limit.",
  PAYLOAD_TOO_LARGE: "The submission is too large. Each document must be 300 KB or smaller.",
  DUPLICATE_VENDOR: "A vendor with this email is already registered.",
  SERVICE_UNAVAILABLE:
    "Registration is temporarily unavailable and nothing was saved. Please try again in a few minutes.",
  REGISTRATION_UNCONFIRMED: `We couldn't confirm whether your registration was saved. ${UNCONFIRMED_GUIDANCE}`,
  DOCUMENT_UPLOAD_FAILED: "We couldn't upload your documents and nothing was saved. Please try again.",
  INTERNAL_ERROR: GENERIC_FAILURE,
};

/** Used when a response carries no recognised code (e.g. a proxy error page). */
const STATUS_MESSAGES: Record<number, string> = {
  400: "Please review the form and try again.",
  409: CODE_MESSAGES.DUPLICATE_VENDOR,
  413: CODE_MESSAGES.PAYLOAD_TOO_LARGE,
  422: CODE_MESSAGES.INVALID_DOCUMENT,
  // A gateway error can arrive while the app is still processing, so the
  // outcome is unknown.
  502: `We couldn't confirm whether your registration was saved. ${UNCONFIRMED_GUIDANCE}`,
  503: "The service is temporarily unavailable. Please try again in a few minutes.",
  504: `We couldn't confirm whether your registration was saved. ${UNCONFIRMED_GUIDANCE}`,
};

/** Codes whose errors are attached to fields the vendor can correct. */
const FIELD_LEVEL_CODES = new Set<VendorRegistrationErrorCode>([
  "VALIDATION_FAILED",
  "MISSING_DOCUMENTS",
  "INVALID_DOCUMENT",
  "DOCUMENT_TOO_LARGE",
  "DUPLICATE_VENDOR",
]);

/** Inline text per field, used for server-reported field errors. */
export const FIELD_MESSAGES: Record<string, string> = {
  category: "Select at least one vendor category.",
  entityName: "Enter the registered entity name (at least 2 characters).",
  email: "Enter a valid email address.",
  website: "Enter a valid website address, or leave it blank.",
  "registeredAddress.address": "Enter the full registered address.",
  "registeredAddress.pin": "Enter a valid 6-digit PIN code.",
  "registeredAddress.contactNumber":
    "Enter a valid 10-digit Indian mobile number (e.g. 98765 43210 or +91 98765 43210).",
  "communicationAddress.address": "Enter the full communication address.",
  "communicationAddress.pin": "Enter a valid 6-digit PIN code.",
  "communicationAddress.contactNumber":
    "Enter a valid 10-digit Indian mobile number (e.g. 98765 43210 or +91 98765 43210).",
  "taxDetails.panNumber": "Enter a valid PAN (e.g. ABCDE1234F).",
  "taxDetails.cinNumber": "Enter a valid 21-character CIN.",
  "taxDetails.gstRegistrationType": "Select a GST registration type.",
  "taxDetails.gstNumber": "Enter a valid 15-character GST number (e.g. 22AAAAA0000A1Z5).",
  "taxDetails.msmeNumber": "Enter your MSME (Udyam) registration number.",
  "taxDetails.msmeType": "Select an MSME type.",
  "taxDetails.msmeClass": "Select an MSME class.",
  "businessDetails.establishmentType": "Select an establishment type.",
  "businessDetails.keyProducts": "Enter at least one key product (2 or more characters each).",
  "businessDetails.specificProducts":
    "Enter at least one specific product (2 or more characters each).",
  "businessDetails.relationDetails":
    "Describe your relationship with AGIHF (at least 3 characters).",
  "applicant.applicantName": "Enter the applicant's name (at least 2 characters).",
  "applicant.authorisedPerson": "Enter the authorised person's name (at least 2 characters).",
};

export type ParsedRegistrationError = FormErrors & {
  /** "fields": resolved by correcting the form. "notice": server or network state. */
  kind: "fields" | "notice";
  message: string;
  /** Extra banner lines for problems that have no inline position. */
  details: string[];
  /** Documents the server rejected; the form clears them so they are chosen again. */
  rejectedDocuments: VendorDocumentKey[];
};

const isErrorCode = (value: unknown): value is VendorRegistrationErrorCode =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(CODE_MESSAGES, value);

/**
 * Turns an API error response into banner text plus inline field and
 * document errors, using only the form's own wording. Server text is never
 * shown. Tolerates non-JSON bodies, such as an HTML error page from a proxy.
 */
export function parseRegistrationError(status: number, body: unknown): ParsedRegistrationError {
  const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const code = isErrorCode(data.code) ? data.code : null;

  let message = code ? CODE_MESSAGES[code] : (STATUS_MESSAGES[status] ?? GENERIC_FAILURE);

  if (code === "REGISTRATION_UNCONFIRMED" && typeof data.reference === "string" && /^[A-Z0-9]{4,16}$/.test(data.reference)) {
    message += ` Reference: ${data.reference}.`;
  }

  const fieldErrors: Record<string, string> = {};
  const documentErrors: Record<string, string> = {};
  let unplaced = 0;

  const serverFields =
    data.fieldErrors && typeof data.fieldErrors === "object"
      ? Object.keys(data.fieldErrors as object)
      : [];

  for (const path of serverFields) {
    if (isVendorDocumentKey(path)) continue; // handled below via documentIssues
    const key = toInlineFieldKey(path);
    if (code === "DUPLICATE_VENDOR" && key === "email") {
      fieldErrors.email = CODE_MESSAGES.DUPLICATE_VENDOR;
    } else if (FIELD_MESSAGES[key]) {
      fieldErrors[key] ??= FIELD_MESSAGES[key];
    } else {
      unplaced++;
    }
  }

  const issues =
    data.documentIssues && typeof data.documentIssues === "object"
      ? (data.documentIssues as Record<string, unknown>)
      : {};

  for (const [key, issue] of Object.entries(issues)) {
    if (isVendorDocumentKey(key) && isDocumentIssueCode(issue)) {
      documentErrors[key] = documentIssueMessage(key, issue);
    }
  }

  for (const key of Array.isArray(data.missingDocuments) ? data.missingDocuments : []) {
    if (typeof key === "string" && isVendorDocumentKey(key)) {
      documentErrors[key] ??= documentIssueMessage(key, "MISSING");
    }
  }

  // A document named in fieldErrors without a recognised issue code.
  for (const path of serverFields) {
    if (isVendorDocumentKey(path)) {
      documentErrors[path] ??= `Please check ${VENDOR_DOCUMENT_LABELS[path]} and choose the file again.`;
    }
  }

  const details =
    unplaced > 0 ? ["Some details could not be accepted. Please review the form and try again."] : [];

  const hasInline = Object.keys(fieldErrors).length > 0 || Object.keys(documentErrors).length > 0;

  return {
    kind: code && FIELD_LEVEL_CODES.has(code) && hasInline ? "fields" : "notice",
    message,
    details,
    fieldErrors,
    documentErrors,
    rejectedDocuments: Object.keys(documentErrors) as VendorDocumentKey[],
  };
}

/** Field paths the form renders inline errors for. Others go in the banner. */
export const INLINE_FIELD_KEYS = new Set([
  "category",
  "entityName",
  "email",
  "website",
  "registeredAddress.address",
  "registeredAddress.pin",
  "registeredAddress.contactNumber",
  "communicationAddress.address",
  "communicationAddress.pin",
  "communicationAddress.contactNumber",
  "taxDetails.panNumber",
  "taxDetails.cinNumber",
  "taxDetails.gstRegistrationType",
  "taxDetails.gstNumber",
  "taxDetails.msmeNumber",
  "taxDetails.msmeType",
  "taxDetails.msmeClass",
  "businessDetails.establishmentType",
  "businessDetails.keyProducts",
  "businessDetails.specificProducts",
  "businessDetails.relationDetails",
  "applicant.applicantName",
  "applicant.authorisedPerson",
]);

/**
 * Inline key for an error path. Array item errors such as
 * "businessDetails.keyProducts.0" are shown on the list's input.
 */
export function toInlineFieldKey(path: string): string {
  return path.replace(/\.\d+$/, "");
}
