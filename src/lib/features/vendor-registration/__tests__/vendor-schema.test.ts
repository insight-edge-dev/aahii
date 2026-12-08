import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeIndianMobile,
  toVendorFieldErrors,
  vendorSchema,
} from "../validations/vendor";
import { validVendorPayload } from "./fixtures";

function errorsFor(payload: unknown) {
  const parsed = vendorSchema.safeParse(payload);
  return parsed.success ? {} : toVendorFieldErrors(parsed.error);
}

describe("mobile number normalisation", () => {
  const accepted = [
    "9876543210",
    "+91 9876543210",
    "+919876543210",
    "+91 98765 43210",
    "+91-98765-43210",
    "91 98765 43210",
    "919876543210",
    "09876543210",
    " 98765 43210 ",
  ];

  for (const input of accepted) {
    it(`normalises "${input}" to 9876543210`, () => {
      assert.equal(normalizeIndianMobile(input), "9876543210");
      const parsed = vendorSchema.safeParse(
        validVendorPayload({
          registeredAddress: { address: "1 Test Street", pin: "781001", contactNumber: input },
        }),
      );
      assert.equal(parsed.success, true);
      if (parsed.success) assert.equal(parsed.data.registeredAddress.contactNumber, "9876543210");
    });
  }

  const rejected = ["12345", "5876543210", "+1 9876543210", "98765432101", "+91 98765", "phone"];

  for (const input of rejected) {
    it(`rejects "${input}"`, () => {
      const errors = errorsFor(
        validVendorPayload({
          registeredAddress: { address: "1 Test Street", pin: "781001", contactNumber: input },
        }),
      );
      assert.match(errors["registeredAddress.contactNumber"] ?? "", /10-digit Indian mobile/);
    });
  }

  it("normalises the communication contact number too", () => {
    const parsed = vendorSchema.safeParse(
      validVendorPayload({
        communicationAddress: {
          sameAsRegistered: false,
          address: "2 Test Road",
          pin: "781002",
          contactNumber: "+91 91234 56789",
        },
      }),
    );
    assert.equal(parsed.success, true);
    if (parsed.success && !parsed.data.communicationAddress.sameAsRegistered) {
      assert.equal(parsed.data.communicationAddress.contactNumber, "9123456789");
    }
  });
});

describe("conditional fields", () => {
  it("requires relation details when a relationship with AGIHF is declared", () => {
    const errors = errorsFor(
      validVendorPayload({
        businessDetails: {
          establishmentType: "proprietorship",
          keyProducts: ["Test Gloves"],
          specificProducts: ["Test Masks"],
          hasRelationWithAGIHF: true,
        },
      }),
    );
    assert.equal(errors["businessDetails.relationDetails"], "Relation details required");
  });

  it("accepts relation details when provided", () => {
    const parsed = vendorSchema.safeParse(
      validVendorPayload({
        businessDetails: {
          establishmentType: "proprietorship",
          keyProducts: ["Test Gloves"],
          specificProducts: ["Test Masks"],
          hasRelationWithAGIHF: true,
          relationDetails: "Former supplier to a test department",
        },
      }),
    );
    assert.equal(parsed.success, true);
  });

  it("accepts the GST registration types the form now sends", () => {
    for (const gstRegistrationType of ["registered", "composite"]) {
      const parsed = vendorSchema.safeParse(
        validVendorPayload({
          taxDetails: {
            panNumber: "ABCDE1234F",
            gstApplicable: true,
            gstRegistrationType,
            gstNumber: "18ABCDE1234F1Z5",
            msmeApplicable: false,
          },
        }),
      );
      assert.equal(parsed.success, true, gstRegistrationType);
    }
  });

  it("rejects the GST values the old form sent, with a clear message", () => {
    const errors = errorsFor(
      validVendorPayload({
        taxDetails: {
          panNumber: "ABCDE1234F",
          gstApplicable: true,
          gstRegistrationType: "regular",
          gstNumber: "18ABCDE1234F1Z5",
          msmeApplicable: false,
        },
      }),
    );
    assert.equal(errors["taxDetails.gstRegistrationType"], "Select a GST registration type");
  });

  it("requires MSME class when MSME applies", () => {
    const errors = errorsFor(
      validVendorPayload({
        taxDetails: {
          panNumber: "ABCDE1234F",
          gstApplicable: false,
          msmeApplicable: true,
          msmeNumber: "UDYAM-AS-00-0000000",
          msmeType: "micro",
        },
      }),
    );
    assert.equal(errors["taxDetails.msmeClass"], "Select an MSME class");
  });

  it("requires CIN for private and public limited companies", () => {
    const errors = errorsFor(
      validVendorPayload({
        businessDetails: {
          establishmentType: "private_ltd",
          keyProducts: ["Test Gloves"],
          specificProducts: ["Test Masks"],
          hasRelationWithAGIHF: false,
        },
      }),
    );
    assert.equal(errors["taxDetails.cinNumber"], "CIN is required for corporate entities");
  });
});

describe("normalisation", () => {
  it("trims and lower-cases the email", () => {
    const parsed = vendorSchema.safeParse(validVendorPayload({ email: "  Test-Vendor@Example.TEST " }));
    assert.equal(parsed.success, true);
    if (parsed.success) assert.equal(parsed.data.email, "test-vendor@example.test");
  });

  it("de-duplicates categories", () => {
    const parsed = vendorSchema.safeParse(validVendorPayload({ category: ["trader", "trader", "manufacturer"] }));
    assert.equal(parsed.success, true);
    if (parsed.success) assert.deepEqual(parsed.data.category, ["trader", "manufacturer"]);
  });

  it("reports errors keyed by dotted field path", () => {
    const errors = errorsFor(validVendorPayload({ email: "not-an-email", category: [] }));
    assert.equal(errors.email, "Enter a valid email address");
    assert.equal(errors.category, "Select at least one vendor category");
  });
});
