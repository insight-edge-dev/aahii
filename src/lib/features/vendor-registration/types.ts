import type { ServerDocumentIssue, VendorDocumentKey } from "./validations/documents";

/**
 * Response contract for POST /api/vendors/register.
 * Shared by the route, the service and the registration form.
 */

export type VendorRegistrationErrorCode =
  | "INVALID_PAYLOAD"
  | "VALIDATION_FAILED"
  | "MISSING_DOCUMENTS"
  | "INVALID_DOCUMENT"
  | "DOCUMENT_TOO_LARGE"
  | "PAYLOAD_TOO_LARGE"
  | "DUPLICATE_VENDOR"
  | "SERVICE_UNAVAILABLE"
  | "REGISTRATION_UNCONFIRMED"
  | "DOCUMENT_UPLOAD_FAILED"
  | "INTERNAL_ERROR";

export type VendorRegistrationSuccessBody = {
  success: true;
  vendorId: string;
};

export type VendorRegistrationErrorBody = {
  success: false;
  code: VendorRegistrationErrorCode;
  /** Human-readable text for API consumers. The form uses its own wording. */
  message: string;
  /** Field path (e.g. "registeredAddress.pin") or document key → message. */
  fieldErrors?: Record<string, string>;
  /** Machine-readable problem per document. */
  documentIssues?: Partial<Record<VendorDocumentKey, ServerDocumentIssue>>;
  missingDocuments?: VendorDocumentKey[];
  /** Support reference when the registration outcome could not be confirmed. */
  reference?: string;
};

export type VendorRegistrationResponseBody =
  | VendorRegistrationSuccessBody
  | VendorRegistrationErrorBody;
