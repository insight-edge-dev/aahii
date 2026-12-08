import { NextResponse } from "next/server";
import { registerVendor } from "@/lib/features/vendor-registration/services/vendor.service";
import {
  MAX_DOCUMENT_SIZE_BYTES,
  VENDOR_DOCUMENT_KEYS,
} from "@/lib/features/vendor-registration/validations/documents";
import type {
  VendorRegistrationErrorBody,
  VendorRegistrationErrorCode,
  VendorRegistrationSuccessBody,
} from "@/lib/features/vendor-registration/types";

/**
 * Largest request a legitimate submission can produce: every document at the
 * size limit plus room for the JSON payload and multipart overhead.
 */
// Not exported: Next.js route files may only export handlers and route config.
const MAX_REQUEST_BYTES =
  VENDOR_DOCUMENT_KEYS.length * MAX_DOCUMENT_SIZE_BYTES + 512 * 1024;

function errorResponse(
  status: number,
  code: VendorRegistrationErrorCode,
  message: string,
  extra: Omit<VendorRegistrationErrorBody, "success" | "code" | "message"> = {},
) {
  const body: VendorRegistrationErrorBody = { success: false, code, message, ...extra };
  return NextResponse.json(body, { status });
}

const tooLarge = () =>
  errorResponse(
    413,
    "PAYLOAD_TOO_LARGE",
    "The submission is too large. Each document must be 300 KB or smaller.",
  );

const TOO_LARGE = Symbol("too-large");

/**
 * Reads the request body, stopping as soon as more than `limit` bytes have
 * arrived. Enforced on bytes actually received, so it also covers chunked
 * requests and a missing or understated Content-Length.
 */
async function readBodyWithLimit(
  req: Request,
  limit: number,
): Promise<Uint8Array | typeof TOO_LARGE> {
  if (!req.body) return new Uint8Array();

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    received += value.byteLength;
    if (received > limit) {
      await reader.cancel().catch(() => undefined);
      return TOO_LARGE;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function POST(req: Request) {
  // Reject an oversized declared length before reading anything.
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return tooLarge();
  }

  let formData: FormData;
  try {
    const body = await readBodyWithLimit(req, MAX_REQUEST_BYTES);
    if (body === TOO_LARGE) return tooLarge();

    // Parse the bounded copy with the original multipart boundary.
    const contentType = req.headers.get("content-type") ?? "";
    formData = await new Response(body as BodyInit, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return errorResponse(400, "INVALID_PAYLOAD", "The submission could not be read.");
  }

  try {
    const result = await registerVendor(formData);

    if (!result.success) {
      return errorResponse(result.status, result.code, result.message, {
        fieldErrors: result.fieldErrors,
        documentIssues: result.documentIssues,
        missingDocuments: result.missingDocuments,
        reference: result.reference,
      });
    }

    const body: VendorRegistrationSuccessBody = { success: true, vendorId: result.vendorId };
    return NextResponse.json(body, { status: 201 });
  } catch (error) {
    // registerVendor handles its own failures; this guards against bugs.
    console.error(
      "[vendor-registration] unhandled route error",
      error instanceof Error ? { type: error.name, message: error.message } : { type: typeof error },
    );
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "Something went wrong while submitting your registration. Please try again.",
    );
  }
}
