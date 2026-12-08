/**
 * Synthetic test data. No real vendor details or documents.
 */
import { Prisma } from "@prisma/client";
import type {
  VendorRegistrationDeps,
  VendorRegistrationRecord,
} from "../services/vendor.service";

/* ================= FILES ================= */

export const SIGNATURES = {
  pdf: [...Buffer.from("%PDF-1.7\n%synthetic test document\n")],
  jpeg: [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01],
  png: [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
    0x44, 0x52, 0x00, 0x00, 0x00, 0x01,
  ],
  svg: [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
  exe: [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00],
  html: [...Buffer.from("<!DOCTYPE html><html><body>synthetic</body></html>")],
  docx: [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00],
} as const;

/** A File starting with `header`, zero-padded to `size` bytes. */
export function makeFile(
  header: readonly number[],
  name: string,
  type: string,
  size = Math.max(header.length, 1024),
): File {
  const bytes = new Uint8Array(size);
  bytes.set(header.slice(0, size));
  return new File([bytes], name, { type });
}

export const validPdf = (name = "pan.pdf", type = "application/pdf") =>
  makeFile(SIGNATURES.pdf, name, type);
export const validJpeg = (name = "cheque.jpg", type = "image/jpeg") =>
  makeFile(SIGNATURES.jpeg, name, type);
export const validPng = (name = "declaration.png", type = "image/png") =>
  makeFile(SIGNATURES.png, name, type);

/* ================= PAYLOAD ================= */

export const TEST_EMAIL = "test-vendor@example.test";

export function validVendorPayload(overrides: Record<string, unknown> = {}) {
  return {
    category: ["trader"],
    entityName: "Synthetic Test Supplies",
    email: TEST_EMAIL,
    registeredAddress: {
      address: "1 Test Street, Test Area",
      pin: "781001",
      contactNumber: "9876543210",
    },
    communicationAddress: { sameAsRegistered: true },
    taxDetails: {
      panNumber: "ABCDE1234F",
      gstApplicable: false,
      msmeApplicable: false,
    },
    businessDetails: {
      establishmentType: "proprietorship",
      keyProducts: ["Test Gloves"],
      specificProducts: ["Test Masks"],
      hasRelationWithAGIHF: false,
    },
    applicant: { applicantName: "Test Applicant", authorisedPerson: "Test Signatory" },
    documentFlags: {
      hasAuthorizationCertificate: false,
      hasTradeLicense: false,
      hasItrYear1: false,
      hasItrYear2: false,
      hasPfRegistration: false,
      hasEsicRegistration: false,
      hasClraRegistration: false,
    },
    ...overrides,
  };
}

export function buildFormData(
  payload: unknown,
  files: Record<string, File | File[]> = {},
): FormData {
  const formData = new FormData();
  formData.append("vendorData", JSON.stringify(payload));
  for (const [key, value] of Object.entries(files)) {
    for (const file of Array.isArray(value) ? value : [value]) formData.append(key, file);
  }
  return formData;
}

export const requiredFiles = () => ({
  PAN_CARD: validPdf(),
  CANCELLED_CHEQUE: validJpeg(),
  DECLARATION_FORM: validPng(),
});

/* ================= PRISMA ERRORS ================= */

export const duplicateEmailError = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed on the fields: (`email`)", {
    code: "P2002",
    clientVersion: "test",
    meta: { modelName: "Vendor", target: ["email"] },
  });

export const otherUniqueError = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
    meta: { modelName: "VendorDocument", target: ["vendorId", "documentType"] },
  });

export const adminShutdownError = () =>
  new Prisma.PrismaClientUnknownRequestError(
    'Error { kind: Db, cause: Some(DbError { severity: "FATAL", code: SqlState(E57P01), message: "terminating connection due to administrator command" }) }',
    { clientVersion: "test" },
  );

export const connectionClosedError = () =>
  new Prisma.PrismaClientKnownRequestError("Server has closed the connection.", {
    code: "P1017",
    clientVersion: "test",
  });

export const foreignKeyError = () =>
  new Prisma.PrismaClientKnownRequestError("Foreign key constraint failed", {
    code: "P2003",
    clientVersion: "test",
    meta: { modelName: "VendorDocument" },
  });

export const unreachableError = () =>
  new Prisma.PrismaClientInitializationError("Can't reach database server", "test", "P1001");

/* ================= FAKE DEPENDENCIES ================= */

type FakeOptions = {
  existingEmails?: string[];
  findError?: unknown;
  /** Thrown by saveRegistration before anything is stored. */
  saveError?: unknown;
  /** Stores the registration, then throws: a commit whose confirmation was lost. */
  commitThenThrow?: unknown;
  /** Another vendor takes the email during the save, which then throws. */
  otherVendorTakesEmailThenThrow?: unknown;
  /** Thrown by every findRegistration call (database down during reconciliation). */
  findRegistrationError?: unknown;
  /** findRegistration never settles (hung query). */
  findRegistrationHangs?: boolean;
  /** The record read back has different document ids. */
  readBackMismatch?: boolean;
  /** Thrown by every destroyDocument call. */
  destroyError?: unknown;
  /** Zero-based index of the upload that should fail. */
  failUploadAt?: number;
  /** Delay each upload, to interleave concurrent registrations. */
  uploadDelayMs?: number;
};

export function createFakeDeps(options: FakeOptions = {}) {
  const emails = new Map<string, string>(
    (options.existingEmails ?? []).map((email) => [email, "existing-vendor-id"]),
  );
  const registrations = new Map<string, VendorRegistrationRecord>();
  const uploads: string[] = [];
  const destroyed: string[] = [];
  const saved: VendorRegistrationRecord[] = [];
  const waits: number[] = [];
  let findRegistrationCalls = 0;

  const persist = (record: VendorRegistrationRecord) => {
    // Mirrors the database's unique constraint on Vendor.email.
    if (emails.has(record.data.email)) throw duplicateEmailError();
    emails.set(record.data.email, record.vendorId);
    registrations.set(record.vendorId, record);
    saved.push(record);
  };

  const deps: VendorRegistrationDeps = {
    async findVendorIdByEmail(email) {
      if (options.findError) throw options.findError;
      return emails.get(email) ?? null;
    },
    async saveRegistration(record) {
      if (options.saveError) throw options.saveError;
      if (options.otherVendorTakesEmailThenThrow) {
        emails.set(record.data.email, "unrelated-vendor-id");
        throw options.otherVendorTakesEmailThenThrow;
      }
      persist(record);
      if (options.commitThenThrow) throw options.commitThenThrow;
    },
    async uploadDocument({ folder }) {
      if (options.uploadDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.uploadDelayMs));
      }
      if (options.failUploadAt === uploads.length) throw new Error("Synthetic Cloudinary outage");
      const publicId = `${folder}/doc-${uploads.length}`;
      uploads.push(publicId);
      return {
        publicId,
        secureUrl: `https://res.cloudinary.test/${publicId}`,
        resourceType: "image",
      };
    },
    async destroyDocument(publicId) {
      if (options.destroyError) throw options.destroyError;
      destroyed.push(publicId);
    },
    async findRegistration(vendorId) {
      findRegistrationCalls++;
      if (options.findRegistrationError) throw options.findRegistrationError;
      if (options.findRegistrationHangs) return new Promise(() => {});
      const record = registrations.get(vendorId);
      if (!record) return null;
      return {
        vendorId: record.vendorId,
        email: record.data.email,
        documents: record.documents.map((doc, i) => ({
          documentType: doc.documentType,
          publicId: options.readBackMismatch && i === 0 ? "someone-else/doc" : doc.publicId,
        })),
      };
    },
    // Real delays aren't needed in tests; a macrotask keeps ordering realistic
    // (an already-settled query wins its race against the timeout).
    wait(ms) {
      waits.push(ms);
      return new Promise((resolve) => setTimeout(resolve, 0));
    },
  };

  return {
    deps,
    uploads,
    destroyed,
    saved,
    waits,
    get findRegistrationCalls() {
      return findRegistrationCalls;
    },
  };
}

/** Captures console.warn / console.error output for the duration of `fn`. */
export async function captureLogs<T>(fn: () => Promise<T>) {
  const lines: string[] = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  const record = (...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  };
  console.warn = record;
  console.error = record;
  try {
    const result = await fn();
    return { result, logs: lines.join("\n") };
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
}
