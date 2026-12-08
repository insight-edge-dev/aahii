import { Prisma } from "@prisma/client";
import type { VendorDocumentKey } from "../validations/documents";

/** Thrown when a document can't be stored in Cloudinary. */
export class DocumentUploadError extends Error {
  readonly documentType: VendorDocumentKey;

  constructor(documentType: VendorDocumentKey, cause: unknown) {
    super(`Upload failed for ${documentType}`, { cause });
    this.name = "DocumentUploadError";
    this.documentType = documentType;
  }
}

/**
 * True for a P2002 on Vendor.email, the only unique constraint a vendor can
 * hit by registering twice. Other P2002s indicate a bug and stay 500s.
 */
export function isDuplicateVendorEmailError(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }

  const meta = error.meta as { target?: unknown; modelName?: unknown } | undefined;
  const target = meta?.target;
  const fields = Array.isArray(target)
    ? target.map(String)
    : typeof target === "string"
      ? [target]
      : [];

  // Prisma reports either field names (["email"]) or the constraint name
  // ("Vendor_email_key"), depending on the engine.
  const isEmail = fields.some(
    (field) => field === "email" || /(^|_)email(_|$)/i.test(field),
  );
  const modelName = meta?.modelName;

  return isEmail && (modelName === undefined || modelName === "Vendor");
}

/**
 * Prisma codes for a database that is unreachable, overloaded or dropped the
 * connection. If one of these interrupts the registration transaction, the
 * commit outcome is uncertain: the transaction may or may not have been
 * committed. registerVendor reconciles before deciding anything.
 */
const UNAVAILABLE_PRISMA_CODES = new Set([
  "P1001", // can't reach database server
  "P1002", // database server timed out
  "P1008", // operation timed out
  "P1017", // server closed the connection
  "P2024", // connection pool timeout
  "P2028", // transaction API error (e.g. closed by timeout)
]);

/** Includes SQLSTATE 57P01-57P03 (admin shutdown, crash shutdown, cannot connect now). */
const UNAVAILABLE_MESSAGE =
  /57P0[123]|terminating connection|server closed the connection|connection (?:terminated|closed|reset|refused)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|can't reach database/i;

export function isDatabaseUnavailableError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientInitializationError) return true;

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return (
      UNAVAILABLE_PRISMA_CODES.has(error.code) ||
      UNAVAILABLE_MESSAGE.test(error.message)
    );
  }

  if (error instanceof Prisma.PrismaClientUnknownRequestError) {
    return UNAVAILABLE_MESSAGE.test(error.message);
  }

  return false;
}

/**
 * True when the database reported an error that aborts the transaction
 * before commit (constraint violations, invalid queries), so nothing was
 * saved and uploaded files can be removed. Connection failures, timeouts and
 * unknown errors are excluded because the commit outcome is uncertain.
 */
export function isConclusiveRollback(error: unknown): boolean {
  if (isDatabaseUnavailableError(error)) return false;
  return (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientValidationError
  );
}

/**
 * A log-safe summary of an error. Prisma validation errors are reduced to
 * their type because their messages can echo query arguments, which here
 * would include vendor personal data.
 */
export function toSafeErrorLog(error: unknown): Record<string, unknown> {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const meta = error.meta as { target?: unknown; modelName?: unknown } | undefined;
    return {
      type: error.name,
      prismaCode: error.code,
      target: meta?.target,
      model: meta?.modelName,
    };
  }

  if (error instanceof Prisma.PrismaClientInitializationError) {
    return { type: error.name, prismaCode: error.errorCode };
  }

  if (error instanceof Prisma.PrismaClientValidationError) {
    return { type: error.name };
  }

  if (error instanceof DocumentUploadError) {
    const cause = error.cause as { message?: unknown; http_code?: unknown } | undefined;
    return {
      type: error.name,
      document: error.documentType,
      cause: typeof cause?.message === "string" ? cause.message : String(cause),
      httpCode: cause?.http_code,
    };
  }

  if (error instanceof Error) {
    return { type: error.name, message: error.message.slice(0, 500), stack: error.stack };
  }

  return { type: typeof error };
}
