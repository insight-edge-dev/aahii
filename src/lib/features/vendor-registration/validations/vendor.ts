import { z } from "zod";

/* ================= COMMON ================= */

const websiteSchema = z.preprocess((val) => {
  if (!val) return undefined;

  if (typeof val === "string" && !/^https?:\/\//i.test(val)) {
    return `https://${val}`;
  }

  return val;
},
z.string().url({
  message: "Enter a valid website URL",
}).optional());

const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((val) => (val === "" ? undefined : val), schema);

/**
 * Normalises Indian mobile numbers entered with a country or trunk prefix and
 * spacing, e.g. "+91 98765 43210", "+91-9876543210", "919876543210" or
 * "09876543210" all become "9876543210". Anything else is returned with only
 * whitespace and hyphens removed, so the regex below can reject it.
 */
export function normalizeIndianMobile(value: unknown): unknown {
  if (typeof value !== "string") return value;

  const compact = value.replace(/[\s-]/g, "");

  if (/^\+91\d{10}$/.test(compact)) return compact.slice(3);
  if (/^91\d{10}$/.test(compact)) return compact.slice(2);
  if (/^0\d{10}$/.test(compact)) return compact.slice(1);

  return compact;
}

const mobileNumberSchema = z.preprocess(
  normalizeIndianMobile,
  z.string().regex(/^[6-9]\d{9}$/, {
    message: "Enter a valid 10-digit Indian mobile number (e.g. 98765 43210 or +91 98765 43210)",
  }),
);

/* ================= ENUMS ================= */

export const categoryEnum = z.enum(
  ["trader", "manufacturer", "authorised_dealer", "service_provider"],
  { message: "Select a valid vendor category" },
);

export const establishmentTypeEnum = z.enum([
  "proprietorship",
  "partnership",
  "private_ltd",
  "public_ltd",
  "trust",
  "llp",
  "society",
  "other",
], { message: "Select an establishment type" });

export const gstRegistrationTypeEnum = z.enum([
  "registered",
  "composite",
  "unregistered",
  "exempt",
], { message: "Select a GST registration type" });

/* ================= DOCUMENT FLAGS ================= */

const documentFlagsSchema = z.object({
  hasAuthorizationCertificate: z.boolean(),
  hasTradeLicense: z.boolean(),
  hasItrYear1: z.boolean(),
  hasItrYear2: z.boolean(),
  hasPfRegistration: z.boolean(),
  hasEsicRegistration: z.boolean(),
  hasClraRegistration: z.boolean(),
});

export const msmeTypeEnum = z.enum(["micro", "small", "medium"], {
  message: "Select an MSME type",
});
export const msmeClassEnum = z.enum(["trading", "service", "manufacturing"], {
  message: "Select an MSME class",
});

/* ================= ADDRESS ================= */

const registeredAddressSchema = z.object({
  address: z.string().min(3, {
    message: "Address must be at least 3 characters",
  }).trim(),

  pin: z.string().trim().regex(/^[1-9][0-9]{5}$/, {
    message: "PIN code must be a valid 6-digit number",
  }),

  contactNumber: mobileNumberSchema,
});

const communicationAddressSchema = z.discriminatedUnion(
  "sameAsRegistered",
  [
    z.object({
      sameAsRegistered: z.literal(true),
    }),
    z.object({
      sameAsRegistered: z.literal(false),
      address: z.string().min(3, {
        message: "Communication address is required",
      }),
      pin: z.string().trim().regex(/^[1-9][0-9]{5}$/, {
        message: "PIN code must be a valid 6-digit number",
      }),
      contactNumber: mobileNumberSchema,
    }),
  ]
);

/* ================= GST ================= */

const gstSchema = z.discriminatedUnion("gstApplicable", [
  z.object({
    gstApplicable: z.literal(true),

    gstRegistrationType: gstRegistrationTypeEnum,

    gstNumber: z.string().regex(
      /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[A-Z0-9]{1}Z[A-Z0-9]{1}$/,
      { message: "Enter a valid GST number" }
    ),
  }),

  z.object({
    gstApplicable: z.literal(false),
  }),
]);

/* ================= MSME ================= */

const msmeSchema = z.discriminatedUnion("msmeApplicable", [
  z.object({
    msmeApplicable: z.literal(true),

    msmeNumber: z.string().min(5, {
      message: "MSME number is required",
    }),

    msmeType: msmeTypeEnum,
    msmeClass: msmeClassEnum,
  }),

  z.object({
    msmeApplicable: z.literal(false),
  }),
]);

/* ================= TAX DETAILS ================= */

const baseTaxSchema = z.object({
  panNumber: z.string().regex(
    /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/,
    { message: "Enter a valid PAN number (ABCDE1234F)" }
  ),

  cinNumber: z
    .string()
    .trim()
    .transform((v) => (v === "" ? undefined : v))
    .refine(
      (v) => v === undefined || /^[A-Z0-9]{21}$/.test(v),
      { message: "Enter a valid CIN number" }
    )
    .optional(),
});

const taxDetailsSchema =
  baseTaxSchema.and(gstSchema).and(msmeSchema);

/* ================= BUSINESS ================= */

const businessDetailsSchema = z.object({
  establishmentType: establishmentTypeEnum,

  keyProducts: z.array(z.string().min(2)).min(1, {
    message: "Enter at least one key product",
  }),

  specificProducts: z.array(z.string().min(2)).min(1, {
    message: "Enter at least one specific product",
  }),

  hasRelationWithAGIHF: z.boolean(),

  relationDetails: emptyToUndefined(
    z.string().min(3, {
      message: "Please provide relation details",
    })
  ).optional(),
}).superRefine((data, ctx) => {
  if (data.hasRelationWithAGIHF && !data.relationDetails) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Relation details required",
      path: ["relationDetails"],
    });
  }
});

/* ================= APPLICANT ================= */

const applicantSchema = z.object({
  applicantName: z.string().min(2, {
    message: "Applicant name must be at least 2 characters",
  }),

  authorisedPerson: z.string().min(2, {
    message: "Authorised person name must be at least 2 characters",
  }),
});

/* ================= MAIN ================= */

export const vendorSchema = z.object({
  category: z
    .array(categoryEnum)
    .min(1, { message: "Select at least one vendor category" })
    // Duplicate categories would violate VendorCategory's unique constraint.
    .transform((categories) => [...new Set(categories)]),

  entityName: z.string().min(2, {
    message: "Entity name must be at least 2 characters",
  }),

  email: z.string().trim().toLowerCase().email({
    message: "Enter a valid email address",
  }),

  website: websiteSchema,

  registeredAddress: registeredAddressSchema,
  communicationAddress: communicationAddressSchema,

  taxDetails: taxDetailsSchema,
  businessDetails: businessDetailsSchema,
  applicant: applicantSchema,
  documentFlags: documentFlagsSchema,

})
.superRefine((data, ctx) => {
  const corporateTypes = ["private_ltd", "public_ltd"];

  if (
    corporateTypes.includes(data.businessDetails.establishmentType) &&
    !data.taxDetails.cinNumber
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "CIN is required for corporate entities",
      path: ["taxDetails", "cinNumber"],
    });
  }
});

export type VendorInput = z.infer<typeof vendorSchema>;

/* ================= FIELD ERRORS ================= */

/** Field path (e.g. "registeredAddress.pin") or document key → message. */
export type VendorFieldErrors = Record<string, string>;

/** Flattens Zod issues to one message per dotted field path. */
export function toVendorFieldErrors(error: z.ZodError): VendorFieldErrors {
  const fieldErrors: VendorFieldErrors = {};

  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "_form";
    if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
  }

  return fieldErrors;
}
