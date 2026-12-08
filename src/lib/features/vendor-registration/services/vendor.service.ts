import { prisma } from "@/lib/prisma";
import cloudinary from "@/lib/cloudinary";
import {
  toVendorFieldErrors,
  vendorSchema,
  type VendorInput,
} from "@/lib/features/vendor-registration/validations/vendor";
import {
  VENDOR_DOCUMENT_KEYS,
  VENDOR_DOCUMENT_LABELS,
  getFileExtension,
  getRequiredDocuments,
  readDocumentHeader,
  validateDocument,
  type ServerDocumentIssue,
  type VendorDocumentKey,
} from "@/lib/features/vendor-registration/validations/documents";
import type { VendorRegistrationErrorCode } from "@/lib/features/vendor-registration/types";
import {
  DocumentUploadError,
  isConclusiveRollback,
  isDatabaseUnavailableError,
  isDuplicateVendorEmailError,
  toSafeErrorLog,
} from "./registration-errors";
import { DocumentType, Prisma, VendorStatus } from "@prisma/client";
import { randomUUID } from "crypto";

/* ===================================================== */
/* ================= REGISTRATION TYPES ================ */
/* ===================================================== */

type UploadedDocument = {
  documentType: VendorDocumentKey;
  fileUrl: string;
  publicId: string;
  originalName: string;
};

type StoredFile = {
  publicId: string;
  secureUrl: string;
  resourceType: string;
};

export type VendorRegistrationRecord = {
  vendorId: string;
  data: VendorInput;
  documents: UploadedDocument[];
};

/** What reconciliation reads back for a registration attempt. */
export type StoredRegistration = {
  vendorId: string;
  email: string;
  documents: { documentType: VendorDocumentKey; publicId: string }[];
};

/**
 * External effects of a registration. Injectable so the flow can be tested
 * without a database or Cloudinary account.
 */
export type VendorRegistrationDeps = {
  findVendorIdByEmail(email: string): Promise<string | null>;
  saveRegistration(record: VendorRegistrationRecord): Promise<void>;
  uploadDocument(input: { buffer: Buffer; folder: string }): Promise<StoredFile>;
  destroyDocument(publicId: string, resourceType: string): Promise<unknown>;
  /** Reads a registration back by id, to settle an uncertain commit. */
  findRegistration(vendorId: string): Promise<StoredRegistration | null>;
  /** Delay used between reconciliation attempts and for their timeouts. */
  wait(ms: number): Promise<void>;
};

export type VendorRegistrationFailure = {
  success: false;
  status: 400 | 409 | 413 | 422 | 500 | 503;
  code: VendorRegistrationErrorCode;
  message: string;
  fieldErrors?: Record<string, string>;
  documentIssues?: Partial<Record<VendorDocumentKey, ServerDocumentIssue>>;
  missingDocuments?: VendorDocumentKey[];
  reference?: string;
};

type FailureExtras = Pick<
  VendorRegistrationFailure,
  "fieldErrors" | "documentIssues" | "missingDocuments" | "reference"
>;

export type VendorRegistrationResult =
  | { success: true; status: 201; vendorId: string }
  | VendorRegistrationFailure;

function fail(
  status: VendorRegistrationFailure["status"],
  code: VendorRegistrationErrorCode,
  message: string,
  extra: FailureExtras = {},
): VendorRegistrationFailure {
  return { success: false, status, code, message, ...extra };
}

/* ===================================================== */
/* ================= DEFAULT DEPENDENCIES ============== */
/* ===================================================== */

/** Strips control characters and caps length before storing a client filename. */
function sanitizeOriginalName(name: string): string {
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "uploaded-file").slice(0, 255);
}

async function saveRegistrationWithPrisma({
  vendorId,
  data,
  documents,
}: VendorRegistrationRecord): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.vendor.create({
      data: {
        id: vendorId,
        entityName: data.entityName,
        email: data.email,
        website: data.website ?? null,
        status: VendorStatus.PENDING,
      },
    });

    await tx.vendorCategory.createMany({
      data: data.category.map((category) => ({ vendorId, category })),
    });

    const communication = data.communicationAddress.sameAsRegistered
      ? data.registeredAddress
      : data.communicationAddress;

    await tx.vendorAddress.create({
      data: {
        vendorId,
        registeredAddress: data.registeredAddress.address,
        registeredPin: data.registeredAddress.pin,
        registeredContact: data.registeredAddress.contactNumber,
        sameAsRegistered: data.communicationAddress.sameAsRegistered,
        communicationAddress: communication.address,
        communicationPin: communication.pin,
        communicationContact: communication.contactNumber,
      },
    });

    const tax = data.taxDetails;
    const gst = tax.gstApplicable ? tax : null;
    const msme = tax.msmeApplicable ? tax : null;

    await tx.vendorTaxDetails.create({
      data: {
        vendorId,
        panNumber: tax.panNumber,
        cinNumber: tax.cinNumber ?? null,
        gstApplicable: tax.gstApplicable,
        gstRegistrationType: gst?.gstRegistrationType ?? null,
        gstNumber: gst?.gstNumber ?? null,
        msmeApplicable: tax.msmeApplicable,
        msmeNumber: msme?.msmeNumber ?? null,
        msmeType: msme?.msmeType ?? null,
        msmeClass: msme?.msmeClass ?? null,
      },
    });

    const business = data.businessDetails;

    await tx.vendorBusinessDetails.create({
      data: {
        vendorId,
        establishmentType: business.establishmentType,
        keyProducts: business.keyProducts,
        specificProducts: business.specificProducts,
        hasRelationWithAGIHF: business.hasRelationWithAGIHF,
        relationDetails: business.hasRelationWithAGIHF
          ? (business.relationDetails ?? null)
          : null,
      },
    });

    await tx.vendorApplicant.create({
      data: {
        vendorId,
        applicantName: data.applicant.applicantName,
        authorisedPerson: data.applicant.authorisedPerson,
      },
    });

    if (documents.length) {
      await tx.vendorDocument.createMany({
        data: documents.map((doc) => ({
          vendorId,
          documentType: doc.documentType as DocumentType,
          fileUrl: doc.fileUrl,
          publicId: doc.publicId,
          originalName: doc.originalName,
        })),
      });
    }
  });
}

export const defaultVendorRegistrationDeps: VendorRegistrationDeps = {
  async findVendorIdByEmail(email) {
    // Case-insensitive so records stored before emails were normalised
    // still count as duplicates.
    const vendor = await prisma.vendor.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    return vendor?.id ?? null;
  },

  saveRegistration: saveRegistrationWithPrisma,

  uploadDocument({ buffer, folder }) {
    return new Promise<StoredFile>((resolve, reject) => {
      cloudinary.uploader
        .upload_stream({ resource_type: "auto", folder }, (error, result) => {
          if (error || !result) {
            return reject(error ?? new Error("Cloudinary returned no result"));
          }
          resolve({
            publicId: result.public_id,
            secureUrl: result.secure_url,
            resourceType: result.resource_type,
          });
        })
        .end(buffer);
    });
  },

  destroyDocument(publicId, resourceType) {
    return cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      invalidate: true,
    });
  },

  async findRegistration(vendorId) {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
      select: {
        id: true,
        email: true,
        documents: { select: { documentType: true, publicId: true } },
      },
    });
    if (!vendor) return null;
    return {
      vendorId: vendor.id,
      email: vendor.email,
      documents: vendor.documents.map((doc) => ({
        documentType: doc.documentType as VendorDocumentKey,
        publicId: doc.publicId,
      })),
    };
  },

  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/* ===================================================== */
/* ================= REGISTER VENDOR =================== */
/* ===================================================== */

const isFileLike = (value: unknown): value is Blob =>
  value instanceof Blob && typeof value.arrayBuffer === "function";

type DocumentRejection = {
  document: VendorDocumentKey;
  code: ServerDocumentIssue;
  extension: string | null;
  declaredType: string;
  size: number;
};

/**
 * Bounds for confirming a registration whose commit outcome is uncertain:
 * up to three read-backs, each limited to a few seconds.
 */
export const RECONCILIATION = {
  delaysMs: [0, 1000, 2000],
  attemptTimeoutMs: 5000,
} as const;

export async function registerVendor(
  formData: FormData,
  deps: VendorRegistrationDeps = defaultVendorRegistrationDeps,
): Promise<VendorRegistrationResult> {
  /* ================= Parse payload ================= */

  const rawEntries = formData.getAll("vendorData");

  if (rawEntries.length > 1) {
    return fail(400, "INVALID_PAYLOAD", "The registration data was sent more than once.");
  }

  const raw = rawEntries[0];

  if (!raw || typeof raw !== "string") {
    return fail(400, "INVALID_PAYLOAD", "The registration data is missing.");
  }

  let jsonPayload: unknown;

  try {
    jsonPayload = JSON.parse(raw);
  } catch {
    return fail(400, "INVALID_PAYLOAD", "The registration data could not be read.");
  }

  const parsed = vendorSchema.safeParse(jsonPayload);

  if (!parsed.success) {
    return fail(400, "VALIDATION_FAILED", "Please correct the highlighted fields.", {
      fieldErrors: toVendorFieldErrors(parsed.error),
    });
  }

  const data = parsed.data;

  /* ================= Collect documents ================= */

  const files = new Map<VendorDocumentKey, File>();
  /** Keys with at least one file attached, valid or not. */
  const provided = new Set<VendorDocumentKey>();
  const documentErrors: Record<string, string> = {};
  const documentIssues: Partial<Record<VendorDocumentKey, ServerDocumentIssue>> = {};
  const rejections: DocumentRejection[] = [];

  for (const key of VENDOR_DOCUMENT_KEYS) {
    const entries = formData.getAll(key).filter(isFileLike) as File[];
    if (!entries.length) continue;

    provided.add(key);

    if (entries.length > 1) {
      documentErrors[key] = `Upload a single file for ${VENDOR_DOCUMENT_LABELS[key]}.`;
      documentIssues[key] = "MULTIPLE_FILES";
      rejections.push({
        document: key,
        code: "MULTIPLE_FILES",
        extension: null,
        declaredType: "",
        size: 0,
      });
      continue;
    }

    files.set(key, entries[0]);
  }

  /* ================= Validate every document before any upload ================= */

  let onlySizeIssues = true;

  for (const [key, file] of files) {
    const info = { name: file.name ?? "", size: file.size, type: file.type ?? "" };
    const result = validateDocument(key, info, await readDocumentHeader(file));

    if (!result.ok) {
      documentErrors[key] = result.issue.message;
      documentIssues[key] = result.issue.code;
      if (result.issue.code !== "FILE_TOO_LARGE") onlySizeIssues = false;
      rejections.push({
        document: key,
        code: result.issue.code,
        extension: getFileExtension(info.name),
        declaredType: info.type,
        size: info.size,
      });
    }
  }

  if (rejections.some((r) => r.code === "MULTIPLE_FILES")) onlySizeIssues = false;

  const missingDocuments = getRequiredDocuments(data).filter((key) => !provided.has(key));

  if (rejections.length) {
    // Only metadata is logged: no filenames, contents or vendor details.
    console.warn("[vendor-registration] documents rejected", { rejections });
  }

  if (missingDocuments.length) {
    for (const key of missingDocuments) {
      documentErrors[key] ??= `${VENDOR_DOCUMENT_LABELS[key]} is required.`;
      documentIssues[key] ??= "MISSING";
    }
    return fail(400, "MISSING_DOCUMENTS", "Please upload all required documents.", {
      fieldErrors: documentErrors,
      documentIssues,
      missingDocuments,
    });
  }

  if (rejections.length) {
    return onlySizeIssues
      ? fail(413, "DOCUMENT_TOO_LARGE", "One or more documents exceed the 300 KB limit.", {
          fieldErrors: documentErrors,
          documentIssues,
        })
      : fail(
          422,
          "INVALID_DOCUMENT",
          "One or more documents are not valid PDF, JPG, JPEG or PNG files.",
          { fieldErrors: documentErrors, documentIssues },
        );
  }

  /* ================= Duplicate check (nothing uploaded yet) ================= */

  // The vendor id doubles as the registration attempt id: it is generated
  // before anything is stored, names the upload folder and is used to read
  // the record back if the commit outcome is uncertain.
  const vendorId = randomUUID();

  try {
    if (await deps.findVendorIdByEmail(data.email)) {
      return duplicateVendor();
    }
  } catch (error) {
    console.error("[vendor-registration] duplicate check failed", toSafeErrorLog(error));
    return isDatabaseUnavailableError(error) ? serviceUnavailable() : internalError();
  }

  /* ================= Upload (nothing in the database yet) ================= */

  const storedFiles: StoredFile[] = [];
  const documents: UploadedDocument[] = [];

  try {
    for (const [key, file] of files) {
      let stored: StoredFile;

      try {
        stored = await deps.uploadDocument({
          buffer: Buffer.from(await file.arrayBuffer()),
          folder: `aahii/vendor-request/${vendorId}`,
        });
      } catch (error) {
        throw new DocumentUploadError(key, error);
      }

      storedFiles.push(stored);
      documents.push({
        documentType: key,
        fileUrl: stored.secureUrl,
        publicId: stored.publicId,
        originalName: sanitizeOriginalName(file.name ?? ""),
      });
    }
  } catch (error) {
    // Safe to clean up: no database write has been attempted.
    await removeStoredFiles(storedFiles, deps);
    console.error("[vendor-registration] upload failed", toSafeErrorLog(error));
    return fail(
      500,
      "DOCUMENT_UPLOAD_FAILED",
      "We couldn't upload your documents. Please try again.",
    );
  }

  /* ================= Save ================= */

  try {
    await deps.saveRegistration({ vendorId, data, documents });
    return { success: true, status: 201, vendorId };
  } catch (error) {
    return handleSaveFailure(error, { vendorId, email: data.email, storedFiles, deps });
  }
}

/* ================= Save failure handling ================= */

type SaveFailureContext = {
  vendorId: string;
  email: string;
  storedFiles: StoredFile[];
  deps: VendorRegistrationDeps;
};

async function handleSaveFailure(
  error: unknown,
  { vendorId, email, storedFiles, deps }: SaveFailureContext,
): Promise<VendorRegistrationResult> {
  // The database rejected the transaction, so nothing was committed.
  if (isConclusiveRollback(error)) {
    await removeStoredFiles(storedFiles, deps);

    if (isDuplicateVendorEmailError(error)) return duplicateVendor();

    console.error("[vendor-registration] registration failed", {
      reference: vendorId,
      ...toSafeErrorLog(error),
    });
    return internalError();
  }

  // Connection lost, timeout or unknown error: the commit may or may not
  // have happened. Read the attempt back before deciding anything.
  console.error("[vendor-registration] commit outcome uncertain, reconciling", {
    reference: vendorId,
    ...toSafeErrorLog(error),
  });

  const outcome = await reconcileRegistration({ vendorId, email, storedFiles, deps });

  switch (outcome.kind) {
    case "confirmed":
      console.warn("[vendor-registration] registration confirmed by reconciliation", {
        reference: vendorId,
      });
      return { success: true, status: 201, vendorId };

    case "email-owned-by-other-vendor":
      // Our transaction can never commit: the email's unique constraint is
      // held by a different vendor. Cleanup is safe.
      await removeStoredFiles(storedFiles, deps);
      return duplicateVendor();

    case "unconfirmed":
      // Documents are kept: deleting them could leave a committed vendor
      // pointing at missing files.
      console.error("[vendor-registration] outcome unconfirmed, documents retained", {
        reference: vendorId,
        reason: outcome.reason,
        uploadFolder: `aahii/vendor-request/${vendorId}`,
        documentCount: storedFiles.length,
      });
      return fail(
        503,
        "REGISTRATION_UNCONFIRMED",
        "We couldn't confirm whether your registration was saved. Please don't submit again yet.",
        { reference: vendorId.slice(0, 8).toUpperCase() },
      );
  }
}

type ReconciliationOutcome =
  | { kind: "confirmed" }
  | { kind: "email-owned-by-other-vendor" }
  | { kind: "unconfirmed"; reason: "not-found" | "mismatch" | "database-unavailable" };

/**
 * Reads the attempt back by its vendor id, a bounded number of times.
 * Success is returned only when the stored vendor has the same id, email
 * and uploaded document ids as this attempt.
 */
async function reconcileRegistration({
  vendorId,
  email,
  storedFiles,
  deps,
}: SaveFailureContext): Promise<ReconciliationOutcome> {
  const expectedIds = new Set(storedFiles.map((file) => file.publicId));
  let reason: "not-found" | "database-unavailable" = "database-unavailable";

  for (const delay of RECONCILIATION.delaysMs) {
    if (delay) await deps.wait(delay);

    try {
      const record = await withTimeout(deps.findRegistration(vendorId), deps);

      if (record) {
        const storedIds = new Set(record.documents.map((doc) => doc.publicId));
        const matches =
          record.vendorId === vendorId &&
          record.email === email &&
          storedIds.size === expectedIds.size &&
          [...expectedIds].every((id) => storedIds.has(id));

        return matches ? { kind: "confirmed" } : { kind: "unconfirmed", reason: "mismatch" };
      }

      const emailOwner = await withTimeout(deps.findVendorIdByEmail(email), deps);
      if (emailOwner && emailOwner !== vendorId) {
        return { kind: "email-owned-by-other-vendor" };
      }

      // Not visible yet. A commit still in flight could appear later, so
      // check again rather than treating this as a rollback.
      reason = "not-found";
    } catch (error) {
      console.error("[vendor-registration] reconciliation attempt failed", {
        reference: vendorId,
        ...toSafeErrorLog(error),
      });
    }
  }

  return { kind: "unconfirmed", reason };
}

class ReconciliationTimeout extends Error {
  constructor() {
    super("Reconciliation attempt timed out");
    this.name = "ReconciliationTimeout";
  }
}

function withTimeout<T>(promise: Promise<T>, deps: VendorRegistrationDeps): Promise<T> {
  return Promise.race([
    promise,
    deps.wait(RECONCILIATION.attemptTimeoutMs).then(() => {
      throw new ReconciliationTimeout();
    }),
  ]);
}

/* ================= Responses ================= */

function duplicateVendor(): VendorRegistrationFailure {
  return fail(409, "DUPLICATE_VENDOR", "A vendor with this email is already registered.", {
    fieldErrors: { email: "A vendor with this email is already registered." },
  });
}

function serviceUnavailable(): VendorRegistrationFailure {
  return fail(
    503,
    "SERVICE_UNAVAILABLE",
    "Registration is temporarily unavailable. Nothing was saved. Please try again in a few minutes.",
  );
}

function internalError(): VendorRegistrationFailure {
  return fail(
    500,
    "INTERNAL_ERROR",
    "Something went wrong while submitting your registration. Please try again.",
  );
}

/** Deletes files uploaded for a registration that is known not to be saved. */
async function removeStoredFiles(
  storedFiles: StoredFile[],
  deps: VendorRegistrationDeps,
): Promise<void> {
  const results = await Promise.allSettled(
    storedFiles.map((file) => deps.destroyDocument(file.publicId, file.resourceType)),
  );

  results.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error("[vendor-registration] cleanup failed", {
        publicId: storedFiles[index].publicId,
        error: toSafeErrorLog(result.reason),
      });
    }
  });
}

/* ===================================================== */
/* ================= APPROVE VENDOR ==================== */
/* ===================================================== */

export async function approveVendor(vendorId: string) {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
      include: { documents: true },
    });

    if (!vendor) {
      return { success: false, status: 404, message: "Vendor not found" };
    }

    if (vendor.status === VendorStatus.APPROVED) {
      return { success: true, status: 200 };
    }

    if (vendor.status !== VendorStatus.PENDING) {
      return {
        success: false,
        status: 400,
        message: "Vendor is not in pending state",
      };
    }

    /* ========== Rename Files FIRST ========== */

    const renamedDocs = await Promise.all(
      vendor.documents.map(async (doc) => {
        const filename = doc.publicId.split("/").pop();
        const newPublicId = `aahii/vendors/${vendorId}/${filename}`;

        const result = await cloudinary.uploader.rename(
          doc.publicId,
          newPublicId,
          { overwrite: true },
        );

        return {
          id: doc.id,
          publicId: result.public_id,
          fileUrl: result.secure_url,
        };
      }),
    );

    /* ========== Short DB Transaction ========== */

    await prisma.$transaction(async (tx) => {
      for (const doc of renamedDocs) {
        await tx.vendorDocument.update({
          where: { id: doc.id },
          data: {
            publicId: doc.publicId,
            fileUrl: doc.fileUrl,
          },
        });
      }

      await tx.vendor.update({
        where: { id: vendorId },
        data: { status: VendorStatus.APPROVED },
      });
    });

    return { success: true, status: 200 };
  } catch (error) {
    console.error("Approve Error:", error);
    return {
      success: false,
      status: 500,
      message: "Approval failed",
    };
  }
}

/* ===================================================== */
/* ================= REJECT VENDOR ===================== */
/* ===================================================== */

export async function rejectVendor(vendorId: string, reason: string) {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
    });

    if (!vendor) {
      return { success: false, status: 404, message: "Vendor not found" };
    }

    if (vendor.status === VendorStatus.REJECTED) {
      return { success: true, status: 200 };
    }

    await prisma.vendor.update({
      where: { id: vendorId },
      data: {
        status: VendorStatus.REJECTED,
        adminReview: {
          upsert: {
            create: {
              rejectionReason: reason,
              reviewedAt: new Date(),
            },
            update: {
              rejectionReason: reason,
              reviewedAt: new Date(),
            },
          },
        },
      },
    });

    return { success: true, status: 200 };
  } catch (error) {
    console.error("Reject Error:", error);
    return {
      success: false,
      status: 500,
      message: "Rejection failed",
    };
  }
}

/* ===================================================== */
/* ================= DELETE VENDOR ===================== */
/* ===================================================== */

type CloudinaryResourceType = "image" | "raw" | "video";

function getCloudinaryResourceType(fileUrl: string): CloudinaryResourceType {
  const match = fileUrl.match(/\/(image|raw|video)\/upload\//);
  return (match?.[1] as CloudinaryResourceType | undefined) ?? "image";
}

export async function deleteVendor(vendorId: string) {
  try {
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId },
      select: {
        id: true,
        documents: {
          select: {
            publicId: true,
            fileUrl: true,
          },
        },
      },
    });

    if (!vendor) {
      return { success: false, status: 404, message: "Vendor not found" };
    }

    // All Vendor relations use onDelete: Cascade, so this removes the
    // registration and its relational data in one database operation.
    await prisma.vendor.delete({ where: { id: vendorId } });

    const cleanupResults = await Promise.allSettled(
      vendor.documents.map((document) =>
        cloudinary.uploader.destroy(document.publicId, {
          invalidate: true,
          resource_type: getCloudinaryResourceType(document.fileUrl),
        }),
      ),
    );

    cleanupResults.forEach((result, index) => {
      if (result.status === "rejected") {
        console.error("Delete Vendor Cloudinary Cleanup Error:", {
          vendorId,
          publicId: vendor.documents[index].publicId,
          error: result.reason,
        });
      }
    });

    return { success: true, status: 200 };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2025"
    ) {
      return { success: false, status: 404, message: "Vendor not found" };
    }

    console.error("Delete Vendor Error:", error);
    return {
      success: false,
      status: 500,
      message: "Unable to delete vendor",
    };
  }
}

/* ===================================================== */
/* ================= FETCH ============================= */
/* ===================================================== */

export async function getVendors(status?: VendorStatus) {
  return prisma.vendor.findMany({
    where: status ? { status } : undefined,
    orderBy: { createdAt: "desc" },
  });
}

export async function getVendorById(id: string) {
  return prisma.vendor.findUnique({
    where: { id },
    include: {
      categories: true,
      address: true,
      taxDetails: true,
      business: true,
      applicant: true,
      documents: true,
    },
  });
}
