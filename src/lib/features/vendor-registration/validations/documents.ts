/**
 * Shared vendor document rules.
 *
 * Imported by both the registration form (client) and the registration
 * service (server), so it must stay free of Node-only APIs.
 *
 * Signature checks are a baseline control: they confirm a file *looks like*
 * an allowed format, not that its contents are harmless.
 */

/* ================= LIMITS ================= */

export const MAX_DOCUMENT_SIZE_BYTES = 300 * 1024;
export const MAX_DOCUMENT_SIZE_LABEL = "300 KB";

/** Bytes needed from the start of a file to identify its format. */
export const DOCUMENT_SIGNATURE_BYTES = 16;

/* ================= DOCUMENT KEYS ================= */

export const VENDOR_DOCUMENT_KEYS = [
  "PAN_CARD",
  "CANCELLED_CHEQUE",
  "DECLARATION_FORM",
  "GST_CERTIFICATE",
  "MSME_CERTIFICATE",
  "AUTHORIZATION_CERTIFICATE",
  "TRADE_LICENSE",
  "ITR_YEAR_1",
  "ITR_YEAR_2",
  "PF_REGISTRATION",
  "ESIC_REGISTRATION",
  "CLRA_REGISTRATION",
] as const;

export type VendorDocumentKey = (typeof VENDOR_DOCUMENT_KEYS)[number];

export const VENDOR_DOCUMENT_LABELS: Record<VendorDocumentKey, string> = {
  PAN_CARD: "PAN Card",
  CANCELLED_CHEQUE: "Cancelled Cheque",
  DECLARATION_FORM: "Declaration Form",
  GST_CERTIFICATE: "GST Certificate",
  MSME_CERTIFICATE: "MSME Certificate",
  AUTHORIZATION_CERTIFICATE: "Authorization Certificate",
  TRADE_LICENSE: "Trade License",
  ITR_YEAR_1: "ITR Year 1",
  ITR_YEAR_2: "ITR Year 2",
  PF_REGISTRATION: "PF Registration",
  ESIC_REGISTRATION: "ESIC Registration",
  CLRA_REGISTRATION: "CLRA Registration",
};

export function isVendorDocumentKey(value: string): value is VendorDocumentKey {
  return (VENDOR_DOCUMENT_KEYS as readonly string[]).includes(value);
}

/* ================= CONDITIONAL REQUIREMENTS ================= */

export type DocumentFlagKey =
  | "hasAuthorizationCertificate"
  | "hasTradeLicense"
  | "hasItrYear1"
  | "hasItrYear2"
  | "hasPfRegistration"
  | "hasEsicRegistration"
  | "hasClraRegistration";

/** Documents the vendor opts into through the checklist. */
export const OPTIONAL_DOCUMENTS: ReadonlyArray<{
  flag: DocumentFlagKey;
  key: VendorDocumentKey;
}> = [
  { flag: "hasAuthorizationCertificate", key: "AUTHORIZATION_CERTIFICATE" },
  { flag: "hasTradeLicense", key: "TRADE_LICENSE" },
  { flag: "hasItrYear1", key: "ITR_YEAR_1" },
  { flag: "hasItrYear2", key: "ITR_YEAR_2" },
  { flag: "hasPfRegistration", key: "PF_REGISTRATION" },
  { flag: "hasEsicRegistration", key: "ESIC_REGISTRATION" },
  { flag: "hasClraRegistration", key: "CLRA_REGISTRATION" },
];

/** Documents every vendor must upload. */
export const ALWAYS_REQUIRED_DOCUMENTS: readonly VendorDocumentKey[] = [
  "PAN_CARD",
  "CANCELLED_CHEQUE",
  "DECLARATION_FORM",
];

export type DocumentRequirementInput = {
  taxDetails: { gstApplicable: boolean; msmeApplicable: boolean };
  documentFlags?: Partial<Record<DocumentFlagKey, boolean>>;
};

/** The documents required for this submission, in display order. */
export function getRequiredDocuments(
  data: DocumentRequirementInput,
): VendorDocumentKey[] {
  const required: VendorDocumentKey[] = [...ALWAYS_REQUIRED_DOCUMENTS];

  if (data.taxDetails.gstApplicable) required.push("GST_CERTIFICATE");
  if (data.taxDetails.msmeApplicable) required.push("MSME_CERTIFICATE");

  for (const { flag, key } of OPTIONAL_DOCUMENTS) {
    if (data.documentFlags?.[flag]) required.push(key);
  }

  return required;
}

/* ================= FORMAT ALLOWLIST ================= */

export type DocumentFormat = "pdf" | "jpeg" | "png";

type FormatRule = {
  label: string;
  extensions: readonly string[];
  /** Canonical MIME type first. Informational only: never used to accept a file. */
  mimeTypes: readonly string[];
  /** Byte sequences expected at the given offset. */
  signature: { offset: number; bytes: readonly number[] }[];
};

export const DOCUMENT_FORMATS: Record<DocumentFormat, FormatRule> = {
  pdf: {
    label: "PDF",
    extensions: ["pdf"],
    mimeTypes: ["application/pdf", "application/x-pdf"],
    // "%PDF-"
    signature: [{ offset: 0, bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }],
  },
  jpeg: {
    label: "JPG",
    extensions: ["jpg", "jpeg"],
    mimeTypes: ["image/jpeg", "image/jpg", "image/pjpeg"],
    // SOI marker followed by the start of the next marker
    signature: [{ offset: 0, bytes: [0xff, 0xd8, 0xff] }],
  },
  png: {
    label: "PNG",
    extensions: ["png"],
    mimeTypes: ["image/png", "image/x-png"],
    // PNG magic number, then the mandatory IHDR chunk type
    signature: [
      { offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
      { offset: 12, bytes: [0x49, 0x48, 0x44, 0x52] },
    ],
  },
};

export const ALLOWED_DOCUMENT_EXTENSIONS: readonly string[] = Object.values(
  DOCUMENT_FORMATS,
).flatMap((format) => format.extensions);

/** Value for `<input type="file" accept>`. */
export const DOCUMENT_ACCEPT_ATTRIBUTE = [
  ...ALLOWED_DOCUMENT_EXTENSIONS.map((ext) => `.${ext}`),
  "application/pdf",
  "image/jpeg",
  "image/png",
].join(",");

export const ALLOWED_DOCUMENT_FORMATS_LABEL = "PDF, JPG, JPEG or PNG";

/** Lower-cased extension after the final dot, or null if there is none. */
export function getFileExtension(fileName: string): string | null {
  const lastDot = fileName.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === fileName.length - 1) return null;
  return fileName.slice(lastDot + 1).toLowerCase();
}

export function getFormatForExtension(
  extension: string | null,
): DocumentFormat | null {
  if (!extension) return null;
  for (const [format, rule] of Object.entries(DOCUMENT_FORMATS)) {
    if (rule.extensions.includes(extension)) return format as DocumentFormat;
  }
  return null;
}

/** Identifies an allowed format from a file's leading bytes. */
export function detectDocumentFormat(header: Uint8Array): DocumentFormat | null {
  for (const [format, rule] of Object.entries(DOCUMENT_FORMATS)) {
    const matches = rule.signature.every(({ offset, bytes }) =>
      bytes.every((byte, i) => header[offset + i] === byte),
    );
    if (matches) return format as DocumentFormat;
  }
  return null;
}

/* ================= VALIDATION ================= */

export type DocumentIssueCode =
  | "EMPTY_FILE"
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FILE_TYPE"
  | "FILE_SIGNATURE_MISMATCH";

export type DocumentIssue = {
  code: DocumentIssueCode;
  message: string;
};

export type DocumentFileInfo = {
  name: string;
  size: number;
  /**
   * The browser-declared MIME type. Not used to accept or reject a file:
   * browsers report it from the extension and OS settings, so it is often
   * missing, generic ("application/octet-stream") or non-standard. The
   * extension and file signature decide instead.
   */
  type: string;
};

/**
 * Checks that don't need the file's contents: emptiness, size and extension.
 */
export function validateDocumentMetadata(
  key: VendorDocumentKey,
  file: DocumentFileInfo,
): DocumentIssue | null {
  const label = VENDOR_DOCUMENT_LABELS[key];

  if (file.size <= 0) {
    return { code: "EMPTY_FILE", message: `${label} file is empty.` };
  }

  if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
    return {
      code: "FILE_TOO_LARGE",
      message: `${label} exceeds the ${MAX_DOCUMENT_SIZE_LABEL} limit.`,
    };
  }

  const format = getFormatForExtension(getFileExtension(file.name));
  if (!format) {
    return {
      code: "UNSUPPORTED_FILE_TYPE",
      message: `${label} must be a ${ALLOWED_DOCUMENT_FORMATS_LABEL} file.`,
    };
  }

  return null;
}

export type DocumentValidationResult =
  | { ok: true; format: DocumentFormat; mimeType: string }
  | { ok: false; issue: DocumentIssue };

/**
 * Full validation: metadata checks plus a file signature that must match the
 * extension. A file is accepted only when both agree on an allowed format,
 * whatever MIME type the browser declared. `header` must hold at least the first DOCUMENT_SIGNATURE_BYTES
 * bytes of the file (fewer only if the file itself is shorter).
 */
export function validateDocument(
  key: VendorDocumentKey,
  file: DocumentFileInfo,
  header: Uint8Array,
): DocumentValidationResult {
  const metadataIssue = validateDocumentMetadata(key, file);
  if (metadataIssue) return { ok: false, issue: metadataIssue };

  const expected = getFormatForExtension(getFileExtension(file.name));
  const detected = detectDocumentFormat(header);

  if (!expected || detected !== expected) {
    const label = VENDOR_DOCUMENT_LABELS[key];
    const formatLabel = expected ? DOCUMENT_FORMATS[expected].label : "supported";
    return {
      ok: false,
      issue: {
        code: "FILE_SIGNATURE_MISMATCH",
        message: `${label} doesn't appear to be a valid ${formatLabel} file. Please upload the original ${ALLOWED_DOCUMENT_FORMATS_LABEL} document.`,
      },
    };
  }

  return { ok: true, format: detected, mimeType: DOCUMENT_FORMATS[detected].mimeTypes[0] };
}

/** Reads the leading bytes needed by validateDocument from a File or Blob. */
export async function readDocumentHeader(file: Blob): Promise<Uint8Array> {
  const buffer = await file.slice(0, DOCUMENT_SIGNATURE_BYTES).arrayBuffer();
  return new Uint8Array(buffer);
}

/* ================= SERVER ISSUE CODES ================= */

/** Per-document problem reported by the registration API. */
export type ServerDocumentIssue = DocumentIssueCode | "MISSING" | "MULTIPLE_FILES";

export const DOCUMENT_ISSUE_CODES: readonly ServerDocumentIssue[] = [
  "EMPTY_FILE",
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FILE_TYPE",
  "FILE_SIGNATURE_MISMATCH",
  "MISSING",
  "MULTIPLE_FILES",
];

export function isDocumentIssueCode(value: unknown): value is ServerDocumentIssue {
  return typeof value === "string" && (DOCUMENT_ISSUE_CODES as readonly string[]).includes(value);
}

/**
 * User-facing text for a document issue code. The form renders server
 * document errors through this, never the server's own wording.
 */
export function documentIssueMessage(key: VendorDocumentKey, issue: ServerDocumentIssue): string {
  const label = VENDOR_DOCUMENT_LABELS[key];
  switch (issue) {
    case "MISSING":
      return `${label} is required.`;
    case "EMPTY_FILE":
      return `${label} file is empty. Please choose the original document.`;
    case "FILE_TOO_LARGE":
      return `${label} exceeds the ${MAX_DOCUMENT_SIZE_LABEL} limit. Please choose a smaller file.`;
    case "UNSUPPORTED_FILE_TYPE":
      return `${label} must be a ${ALLOWED_DOCUMENT_FORMATS_LABEL} file.`;
    case "FILE_SIGNATURE_MISMATCH":
      return `${label} doesn't match its file type. Please upload the original ${ALLOWED_DOCUMENT_FORMATS_LABEL} document.`;
    case "MULTIPLE_FILES":
      return `Upload a single file for ${label}.`;
  }
}
