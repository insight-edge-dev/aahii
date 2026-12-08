"use client";

import React, { useEffect, useRef, useState, ChangeEvent, FormEvent } from "react";
import {
  Building2,
  CheckCircle2,
  Loader2,
  Briefcase,
  Mail,
  Globe,
  MapPin,
  Map,
  Phone,
  CreditCard,
  FileText,
  Factory,
  Package,
  UploadCloud,
  Trash2,
  User,
  AlertCircle,
} from "lucide-react";
import {
  DOCUMENT_ACCEPT_ATTRIBUTE,
  MAX_DOCUMENT_SIZE_LABEL,
  OPTIONAL_DOCUMENTS,
  VENDOR_DOCUMENT_LABELS,
  readDocumentHeader,
  validateDocument,
  type DocumentFlagKey,
  type VendorDocumentKey,
} from "../validations/documents";
import {
  INLINE_FIELD_KEYS,
  NETWORK_MESSAGE,
  SUBMIT_TIMEOUT_MS,
  TIMEOUT_MESSAGE,
  createInitialVendorForm,
  parseRegistrationError,
  toInlineFieldKey,
  validateVendorForm,
  type VendorFormState,
} from "../utils/vendor-form";

type ErrorMap = Record<string, string>;
type FileMap = Partial<Record<VendorDocumentKey, File>>;
type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type FormError = { kind: "fields" | "notice"; message: string; details: string[] };

/** Maps error paths to the keys the form renders, keeping the first message. */
function toInlineErrors(errors: ErrorMap): ErrorMap {
  const inline: ErrorMap = {};
  for (const [path, message] of Object.entries(errors)) {
    const key = toInlineFieldKey(path);
    if (!(key in inline)) inline[key] = message;
  }
  return inline;
}

function withoutKeys<T extends object>(map: T, keys: string[]): T {
  if (!keys.some((key) => key in map)) return map;
  const next = { ...map };
  for (const key of keys) delete next[key as keyof T];
  return next;
}

/** DOM id for a field path, e.g. "registeredAddress.pin" → "vendor-registeredAddress-pin". */
const fid = (key: string) => `vendor-${key.replace(/\./g, "-")}`;
const errId = (key: string) => `${fid(key)}-error`;

/**
 * Scrolls to and focuses the first invalid control (F1). Falls back to the
 * form banner for errors that have no field.
 */
function focusFirstError() {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const invalid = document.querySelector<HTMLElement>('form [aria-invalid="true"]');
      const target = invalid ?? document.querySelector<HTMLElement>("[data-form-error]");
      if (!target) return;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.focus({ preventScroll: true });
    }),
  );
}

const inputBase = "w-full rounded-lg border py-2.5 px-3.5 text-sm focus:ring-2 transition-all outline-none bg-gray-50/50 focus:bg-white";
const inputValid = "border-gray-300 focus:border-blue-500 focus:ring-blue-500/20";
const inputInvalid = "border-red-500 focus:border-red-500 focus:ring-red-500/20";
const labelStyles = "block text-sm font-medium text-gray-700 mb-1.5";
const keyboardFocus = "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500 has-[:focus-visible]:ring-offset-2";

function Required() {
  return <span className="text-red-500" aria-hidden="true">*</span>;
}

function FieldError({ fieldKey, message }: { fieldKey: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={errId(fieldKey)} data-field-error className="text-xs text-red-600 font-medium mt-1.5 flex items-center">
      <AlertCircle className="w-3 h-3 mr-1 shrink-0" aria-hidden="true" />
      <span className="sr-only">Error: </span>
      {message}
    </p>
  );
}

/** Accessibility and styling props for a field that may have an error (F2). */
function fieldPropsFor(fieldErrors: ErrorMap) {
  return {
    a11y: (key: string) => ({
      id: fid(key),
      "aria-invalid": fieldErrors[key] ? (true as const) : undefined,
      "aria-describedby": fieldErrors[key] ? errId(key) : undefined,
    }),
    inputClass: (key: string, extra = "") =>
      `${inputBase} ${fieldErrors[key] ? inputInvalid : inputValid} ${extra}`.trim(),
  };
}

// ==========================================
// 1. MASTER CONTROLLER (Holds State & Submit)
// ==========================================
export default function VendorRegistrationSystem() {
  const [form, setForm] = useState<VendorFormState>(createInitialVendorForm);
  const [files, setFiles] = useState<FileMap>({});
  const [fileErrors, setFileErrors] = useState<ErrorMap>({});
  const [fieldErrors, setFieldErrors] = useState<ErrorMap>({});
  const [formError, setFormError] = useState<FormError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  // Blocks a second submit fired before React re-renders the disabled button.
  const submittingRef = useRef(false);
  const successHeadingRef = useRef<HTMLHeadingElement>(null);

  // F9: move focus to the confirmation so assistive technology announces it.
  useEffect(() => {
    if (isSuccess) successHeadingRef.current?.focus();
  }, [isSuccess]);

  const clearFieldErrors = (...keys: string[]) => setFieldErrors((prev) => withoutKeys(prev, keys));

  const removeDocument = (key: VendorDocumentKey) => {
    setFiles((prev) => withoutKeys(prev, [key]));
    setFileErrors((prev) => withoutKeys(prev, [key]));
  };

  const handleDocumentSelect = async (key: VendorDocumentKey, file: File | undefined) => {
    setFileErrors((prev) => withoutKeys(prev, [key]));

    if (!file) {
      setFiles((prev) => withoutKeys(prev, [key]));
      return;
    }

    let error: string | null = null;
    try {
      const result = validateDocument(
        key,
        { name: file.name, size: file.size, type: file.type },
        await readDocumentHeader(file),
      );
      if (!result.ok) error = result.issue.message;
    } catch {
      error = `${VENDOR_DOCUMENT_LABELS[key]} could not be read. Please choose the file again.`;
    }

    if (error) {
      setFiles((prev) => withoutKeys(prev, [key]));
      setFileErrors((prev) => ({ ...prev, [key]: error }));
      return;
    }

    setFiles((prev) => ({ ...prev, [key]: file }));
  };

  /**
   * Shows the banner and inline errors, then focuses the first problem.
   * Local "is required" messages never replace a more specific error already
   * shown for a rejected file; server messages always win.
   */
  const showErrors = (
    error: FormError,
    fields: ErrorMap,
    documents: ErrorMap,
    source: "local" | "server",
  ) => {
    const inline = toInlineErrors(fields);
    setFieldErrors(inline);
    setFileErrors((prev) =>
      source === "server" ? { ...prev, ...documents } : { ...documents, ...prev },
    );
    const extra = Object.entries(inline)
      .filter(([key]) => !INLINE_FIELD_KEYS.has(key))
      .map(([, text]) => text);
    setFormError({ ...error, details: [...error.details, ...extra] });
    focusFirstError();
  };

  const showNotice = (message: string) => {
    setFormError({ kind: "notice", message, details: [] });
    focusFirstError();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setFormError(null);

    const { payload, fieldErrors: localFieldErrors, documentErrors } = validateVendorForm(form, files);
    const problemCount =
      Object.keys(toInlineErrors(localFieldErrors)).length + Object.keys(documentErrors).length;

    if (problemCount > 0) {
      showErrors(
        {
          kind: "fields",
          message: `Please correct the ${problemCount} highlighted ${problemCount === 1 ? "field" : "fields"}.`,
          details: [],
        },
        localFieldErrors,
        documentErrors,
        "local",
      );
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setFieldErrors({});

    // F5: never wait indefinitely; the request is not retried automatically.
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SUBMIT_TIMEOUT_MS);

    try {
      const formData = new FormData();
      formData.append("vendorData", JSON.stringify(payload));

      for (const [key, file] of Object.entries(files)) {
        if (file) formData.append(key, file);
      }

      const response = await fetch("/api/vendors/register", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const parsed = parseRegistrationError(response.status, body);

        // F3: a document the server rejected must be chosen again, so it
        // never shows as both selected and invalid.
        if (parsed.rejectedDocuments.length) {
          setFiles((prev) => withoutKeys(prev, parsed.rejectedDocuments));
        }

        showErrors(
          { kind: parsed.kind, message: parsed.message, details: parsed.details },
          parsed.fieldErrors,
          parsed.documentErrors,
          "server",
        );
        return;
      }

      setIsSuccess(true);
      window.scrollTo({ top: 0, behavior: "smooth" }); // Scroll user to top to see message
    } catch {
      showNotice(controller.signal.aborted ? TIMEOUT_MESSAGE : NETWORK_MESSAGE);
    } finally {
      window.clearTimeout(timer);
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (isSuccess) {
    return (
      <div className="max-w-3xl mx-auto p-4 sm:p-6 lg:p-8 mt-12 min-h-[60vh] flex items-center justify-center">
        <div role="status" aria-live="polite" className="bg-white p-10 sm:p-14 rounded-3xl shadow-xl border border-gray-100 text-center animate-in fade-in zoom-in slide-in-from-bottom-4 duration-500">
          <div className="mx-auto w-24 h-24 bg-green-50 rounded-full flex items-center justify-center mb-6 ring-8 ring-green-50/50">
            <CheckCircle2 className="w-12 h-12 text-green-500" aria-hidden="true" />
          </div>
          <h2 ref={successHeadingRef} tabIndex={-1} className="text-3xl font-extrabold text-gray-900 mb-4 tracking-tight outline-none">
            Registration Successful
          </h2>
          <p className="text-gray-500 text-lg mb-10 max-w-md mx-auto leading-relaxed">
            Thank you for registering. Your vendor details and documents have been submitted securely and are now pending for review.
          </p>
          <div className="flex flex-col sm:flex-row justify-center gap-4">
            <button
              onClick={() => window.location.reload()} // Quick way to reset state
              className="px-6 py-3.5 bg-white border border-gray-200 text-gray-700 font-semibold rounded-xl hover:bg-gray-50 hover:border-gray-300 transition-all active:scale-[0.98]"
            >
              Submit Another Vendor
            </button>
            <button
              onClick={() => window.location.href = '/'} // Redirect to your home/dashboard
              className="px-6 py-3.5 bg-blue-600 text-white font-semibold rounded-xl hover:bg-blue-700 transition-all shadow-md hover:shadow-lg focus:ring-4 focus:ring-blue-500/30 active:scale-[0.98]"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      </div>
    );
  }

  // F6: a field-level banner disappears once every highlighted problem is
  // fixed. Server and network notices stay until the next submission.
  const hasOpenErrors = Object.keys(fieldErrors).length > 0 || Object.keys(fileErrors).length > 0;
  const visibleFormError = formError?.kind === "fields" && !hasOpenErrors ? null : formError;

  const documentProps: DocumentProps = {
    files,
    fileErrors,
    onSelect: handleDocumentSelect,
    onRemove: removeDocument,
  };

  const sectionProps: SectionProps = {
    form,
    setForm,
    fieldErrors,
    clearFieldErrors,
    removeDocument,
    documentProps,
  };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 lg:p-8 space-y-8 bg-gray-50/50 min-h-screen">

      {/* Enhanced Header */}
      <div className="text-center mb-10 pb-6 border-b border-gray-200">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-blue-100 mb-4 shadow-sm">
          <Building2 className="w-8 h-8 text-blue-600" aria-hidden="true" />
        </div>
        <h1 className="text-3xl font-extrabold text-gray-900 tracking-tight">
          Vendor Registration
        </h1>
        <p className="text-gray-500 mt-3 max-w-2xl mx-auto text-sm sm:text-base">
          Join our network. Please provide your business details and upload the required compliance documents to complete your onboarding profile.
        </p>
        <p className="text-gray-500 mt-2 text-xs">Fields marked <Required /> are required.</p>
      </div>

      {/* F8: shared validation shows every problem inline; required attributes stay for semantics. */}
      <form onSubmit={handleSubmit} noValidate className="space-y-8 relative">
        <VendorDetailsSection {...sectionProps} />
        <DocumentsSection {...sectionProps} />

        {visibleFormError && (
          <div data-form-error tabIndex={-1} role="alert" className="flex items-start space-x-3 p-4 rounded-xl border border-red-200 bg-red-50 text-sm text-red-700 outline-none focus-visible:ring-2 focus-visible:ring-red-500">
            <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">{visibleFormError.message}</p>
              {visibleFormError.details.length > 0 && (
                <ul className="mt-1 list-disc list-inside">
                  {visibleFormError.details.map((detail) => <li key={detail}>{detail}</li>)}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* Standard Inline Submit Button */}
        <div className="pt-4 flex justify-end items-center mt-8">
          <button
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className="flex items-center space-x-2 px-8 py-3 bg-blue-600 text-white font-semibold rounded-lg hover:bg-blue-700 focus:outline-none focus:ring-4 focus:ring-blue-500/30 disabled:opacity-70 disabled:cursor-not-allowed transition-all active:scale-[0.98] shadow-sm"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
                <span>Processing...</span>
              </>
            ) : (
              <>
                <span>Submit Registration</span>
                <CheckCircle2 className="w-5 h-5 ml-1" aria-hidden="true" />
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}

// ==========================================
// 2. SHARED: Yes/No radio group
// ==========================================
function YesNoToggle({
  name,
  question,
  value,
  onChange,
  className,
}: {
  name: string;
  question: string;
  value: boolean;
  onChange: (value: boolean) => void;
  className: string;
}) {
  const questionId = `vendor-${name}-question`;
  const option = (optionValue: boolean, selectedClass: string) => (
    <label className={`relative cursor-pointer px-5 py-1.5 text-sm font-medium rounded-md transition-all ${keyboardFocus} ${value === optionValue ? selectedClass : 'text-gray-500 hover:text-gray-700'}`}>
      <input type="radio" name={name} value={optionValue ? "yes" : "no"} className="sr-only" checked={value === optionValue} onChange={() => onChange(optionValue)} />
      {optionValue ? "Yes" : "No"}
    </label>
  );

  return (
    <div className={className}>
      <span id={questionId} className="text-sm font-semibold text-gray-900">{question}</span>
      <div role="radiogroup" aria-labelledby={questionId} className="flex bg-gray-100 p-1 rounded-lg w-fit">
        {option(true, "bg-white shadow-sm text-blue-600")}
        {option(false, "bg-white shadow-sm text-gray-900")}
      </div>
    </div>
  );
}

// ==========================================
// 3. SHARED: Document upload box
// ==========================================
type DocumentProps = {
  files: FileMap;
  fileErrors: ErrorMap;
  onSelect: (key: VendorDocumentKey, file: File | undefined) => void;
  onRemove: (key: VendorDocumentKey) => void;
};

function FileUploadBox({
  fileKey,
  required = false,
  files,
  fileErrors,
  onSelect,
  onRemove,
}: DocumentProps & { fileKey: VendorDocumentKey; required?: boolean }) {
  const error = fileErrors[fileKey];
  // An error always wins, so a box is never shown as both selected and invalid.
  const currentFile = error ? undefined : files[fileKey];
  const label = VENDOR_DOCUMENT_LABELS[fileKey];
  const inputId = `vendor-doc-${fileKey}`;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;

  return (
    <div className={`relative flex flex-col p-5 border-2 border-dashed rounded-xl transition-all group focus-within:ring-2 focus-within:ring-blue-500 focus-within:ring-offset-2
      ${currentFile ? 'border-green-400 bg-green-50/30' : error ? 'border-red-400 bg-red-50/50' : 'border-gray-200 bg-gray-50 hover:bg-gray-100 hover:border-blue-400'}`}>

      <div className="flex justify-between items-start mb-3 gap-2">
        <label htmlFor={inputId} className="text-sm font-semibold text-gray-900">
          {label} {required && <span className="text-red-500 ml-1" aria-hidden="true">*</span>}
        </label>
        <span id={hintId} className="text-[10px] font-medium text-gray-500 bg-white px-2 py-0.5 rounded-full border border-gray-200 whitespace-nowrap">Max {MAX_DOCUMENT_SIZE_LABEL}</span>
      </div>

      {currentFile ? (
        <div className="flex items-center justify-between bg-white border border-green-200 p-3 rounded-lg shadow-sm">
          <div className="flex items-center space-x-3 overflow-hidden">
            <div className="bg-green-100 p-1.5 rounded-md">
              <CheckCircle2 className="w-4 h-4 text-green-600" aria-hidden="true" />
            </div>
            <span className="text-sm font-medium text-gray-700 truncate"><span className="sr-only">Selected file: </span>{currentFile.name}</span>
          </div>
          <button type="button" aria-label={`Remove ${label} (${currentFile.name})`} onClick={() => onRemove(fileKey)} className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors ml-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <Trash2 className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="relative flex flex-col items-center justify-center py-4 bg-white border border-gray-200 rounded-lg shadow-sm group-hover:border-blue-300 transition-colors">
          <UploadCloud className="w-6 h-6 text-gray-400 mb-2 group-hover:text-blue-500 transition-colors" aria-hidden="true" />
          <span className="text-sm font-medium text-blue-600 group-hover:text-blue-700" aria-hidden="true">{error ? "Choose a different file" : "Click to browse"}</span>
          <input
            id={inputId}
            required={required}
            type="file"
            accept={DOCUMENT_ACCEPT_ATTRIBUTE}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // allow re-selecting the same file after an error
              onSelect(fileKey, file);
            }}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>
      )}
      {error && (
        <span id={errorId} role="alert" data-field-error className="text-xs text-red-600 font-medium mt-2 flex items-start">
          <AlertCircle className="w-3 h-3 mr-1 mt-0.5 shrink-0" aria-hidden="true" />
          <span><span className="sr-only">Error: </span>{error}</span>
        </span>
      )}
    </div>
  );
}

type SectionProps = {
  form: VendorFormState;
  setForm: SetState<VendorFormState>;
  fieldErrors: ErrorMap;
  clearFieldErrors: (...keys: string[]) => void;
  removeDocument: (key: VendorDocumentKey) => void;
  documentProps: DocumentProps;
};

// ==========================================
// 4. SUB-COMPONENT: Vendor Details (Section 1)
// ==========================================
function VendorDetailsSection({ form, setForm, fieldErrors, clearFieldErrors, removeDocument, documentProps }: SectionProps) {
  const CATEGORIES = [
    { value: "trader", label: "Trader" },
    { value: "manufacturer", label: "Manufacturer" },
    { value: "authorised_dealer", label: "Authorised Dealer" },
    { value: "service_provider", label: "Service Provider" },
  ];
  const isCinRequired = ["private_ltd", "public_ltd"].includes(
    form.businessDetails.establishmentType,
  );
  const { a11y, inputClass } = fieldPropsFor(fieldErrors);

  const handleTopLevelChange = (e: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    clearFieldErrors(name);
  };

  const handleNestedChange = <S extends "registeredAddress" | "communicationAddress" | "taxDetails" | "businessDetails">(
    section: S,
    field: keyof VendorFormState[S] & string,
    value: VendorFormState[S][keyof VendorFormState[S]],
  ) => {
    setForm((prev) => ({
      ...prev,
      [section]: { ...prev[section], [field]: value },
    }));
    clearFieldErrors(`${section}.${field}`);
  };

  const setGstApplicable = (applicable: boolean) => {
    handleNestedChange("taxDetails", "gstApplicable", applicable);
    if (!applicable) {
      removeDocument("GST_CERTIFICATE");
      clearFieldErrors("taxDetails.gstRegistrationType", "taxDetails.gstNumber");
    }
  };

  const setMsmeApplicable = (applicable: boolean) => {
    handleNestedChange("taxDetails", "msmeApplicable", applicable);
    if (!applicable) {
      removeDocument("MSME_CERTIFICATE");
      clearFieldErrors("taxDetails.msmeNumber", "taxDetails.msmeType", "taxDetails.msmeClass");
    }
  };

  const setSameAsRegistered = (same: boolean) => {
    handleNestedChange("communicationAddress", "sameAsRegistered", same);
    if (same) {
      clearFieldErrors("communicationAddress.address", "communicationAddress.pin", "communicationAddress.contactNumber");
    }
  };

  const sectionStyles = "mb-10 pb-8 border-b border-gray-100 last:border-0";
  const categoryError = fieldErrors["category"];

  return (
    <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-gray-100">

      {/* 1. Category (Upgraded to Pill Toggles) */}
      <div className={sectionStyles}>
        <div className="flex items-center space-x-2 mb-4">
          <Briefcase className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 id="vendor-category-heading" className="text-xl font-semibold text-gray-900">1. Business Category <Required /></h2>
        </div>
        <div role="group" aria-labelledby="vendor-category-heading" className="flex flex-wrap gap-3">
          {CATEGORIES.map((cat) => {
            const isSelected = form.category.includes(cat.value);
            return (
              <label
                key={cat.value}
                className={`relative flex items-center justify-center px-5 py-2.5 rounded-xl border cursor-pointer transition-all select-none ${keyboardFocus}
                  ${isSelected
                    ? 'bg-blue-50 border-blue-600 text-blue-700 shadow-sm'
                    : categoryError ? 'bg-white border-red-400 text-gray-600 hover:bg-gray-50' : 'bg-white border-gray-200 text-gray-600 hover:border-gray-300 hover:bg-gray-50'
                  }`}
              >
                <input
                  type="checkbox"
                  className="sr-only" // visually hidden but keyboard-operable
                  checked={isSelected}
                  aria-invalid={categoryError ? true : undefined}
                  aria-describedby={categoryError ? errId("category") : undefined}
                  onChange={() => {
                    setForm((prev) => ({
                      ...prev,
                      category: isSelected
                        ? prev.category.filter((c) => c !== cat.value)
                        : [...prev.category, cat.value],
                    }));
                    clearFieldErrors("category");
                  }}
                />
                {isSelected && <CheckCircle2 className="w-4 h-4 mr-1.5" aria-hidden="true" />}
                <span className="text-sm font-semibold">{cat.label}</span>
              </label>
            );
          })}
        </div>
        <FieldError fieldKey="category" message={categoryError} />
      </div>

      {/* 2. Basic Info (Upgraded with icons) */}
      <div className={sectionStyles}>
        <div className="flex items-center space-x-2 mb-4">
          <Building2 className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 className="text-xl font-semibold text-gray-900">2. Basic Information</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label htmlFor={fid("entityName")} className={labelStyles}>Entity Name <Required /></label>
            <input required name="entityName" {...a11y("entityName")} value={form.entityName} onChange={handleTopLevelChange} className={inputClass("entityName")} placeholder="Registered company name" />
            <FieldError fieldKey="entityName" message={fieldErrors["entityName"]} />
          </div>
          <div>
            <label htmlFor={fid("email")} className={labelStyles}>Email Address <Required /></label>
            <div className="relative">
              <Mail className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" aria-hidden="true" />
              <input required type="email" name="email" autoComplete="email" {...a11y("email")} value={form.email} onChange={handleTopLevelChange} className={inputClass("email", "pl-10")} placeholder="company@example.com" />
            </div>
            <FieldError fieldKey="email" message={fieldErrors["email"]} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor={fid("website")} className={labelStyles}>Website (Optional)</label>
            <div className="relative">
              <Globe className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" aria-hidden="true" />
              <input type="url" name="website" {...a11y("website")} value={form.website} onChange={handleTopLevelChange} className={inputClass("website", "pl-10")} placeholder="https://www.example.com" />
            </div>
            <FieldError fieldKey="website" message={fieldErrors["website"]} />
          </div>
        </div>
      </div>

      {/* 3 & 4. Address Section */}
      <div className={sectionStyles}>
        <div className="flex items-center space-x-2 mb-4">
          <MapPin className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 className="text-xl font-semibold text-gray-900">3. Registered Address</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
          <div className="md:col-span-3">
            <label htmlFor={fid("registeredAddress.address")} className={labelStyles}>Full Address <Required /></label>
            <textarea required rows={2} {...a11y("registeredAddress.address")} value={form.registeredAddress.address} onChange={(e) => handleNestedChange("registeredAddress", "address", e.target.value)} className={inputClass("registeredAddress.address", "resize-none")} placeholder="Building, Street, Area..." />
            <FieldError fieldKey="registeredAddress.address" message={fieldErrors["registeredAddress.address"]} />
          </div>
          <div>
            <label htmlFor={fid("registeredAddress.pin")} className={labelStyles}>PIN Code <Required /></label>
            <div className="relative">
              <Map className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" aria-hidden="true" />
              <input required inputMode="numeric" maxLength={6} pattern="[1-9][0-9]{5}" {...a11y("registeredAddress.pin")} value={form.registeredAddress.pin} onChange={(e) => handleNestedChange("registeredAddress", "pin", e.target.value)} className={inputClass("registeredAddress.pin", "pl-10")} placeholder="e.g. 110001" />
            </div>
            <FieldError fieldKey="registeredAddress.pin" message={fieldErrors["registeredAddress.pin"]} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor={fid("registeredAddress.contactNumber")} className={labelStyles}>Contact Number <Required /></label>
            <div className="relative">
              <Phone className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" aria-hidden="true" />
              <input required type="tel" inputMode="tel" autoComplete="tel" maxLength={16} {...a11y("registeredAddress.contactNumber")} value={form.registeredAddress.contactNumber} onChange={(e) => handleNestedChange("registeredAddress", "contactNumber", e.target.value)} className={inputClass("registeredAddress.contactNumber", "pl-10")} placeholder="+91 98765 43210" />
            </div>
            <FieldError fieldKey="registeredAddress.contactNumber" message={fieldErrors["registeredAddress.contactNumber"]} />
          </div>
        </div>

        {/* 4. Communication Address */}
        <div className="flex items-center justify-between mb-5 mt-8 border-t border-gray-100 pt-8">
          <div className="flex items-center space-x-2">
            <Map className="w-5 h-5 text-blue-600" aria-hidden="true" />
            <h2 className="text-xl font-semibold text-gray-900">4. Communication Address</h2>
          </div>
          <label className="flex items-center space-x-2 cursor-pointer bg-gray-50 px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-100 transition-colors">
            <input type="checkbox" checked={form.communicationAddress.sameAsRegistered} onChange={(e) => setSameAsRegistered(e.target.checked)} className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500" />
            <span className="text-sm font-medium text-gray-700">Same as Registered</span>
          </label>
        </div>

        {!form.communicationAddress.sameAsRegistered && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 animate-in fade-in slide-in-from-top-2 duration-300">
            <div className="md:col-span-3">
              <label htmlFor={fid("communicationAddress.address")} className={labelStyles}>Full Address <Required /></label>
              <textarea required rows={2} {...a11y("communicationAddress.address")} value={form.communicationAddress.address} onChange={(e) => handleNestedChange("communicationAddress", "address", e.target.value)} className={inputClass("communicationAddress.address", "resize-none")} />
              <FieldError fieldKey="communicationAddress.address" message={fieldErrors["communicationAddress.address"]} />
            </div>
            <div>
              <label htmlFor={fid("communicationAddress.pin")} className={labelStyles}>PIN Code <Required /></label>
              <input required inputMode="numeric" maxLength={6} pattern="[1-9][0-9]{5}" {...a11y("communicationAddress.pin")} value={form.communicationAddress.pin} onChange={(e) => handleNestedChange("communicationAddress", "pin", e.target.value)} className={inputClass("communicationAddress.pin")} />
              <FieldError fieldKey="communicationAddress.pin" message={fieldErrors["communicationAddress.pin"]} />
            </div>
            <div className="md:col-span-2">
              <label htmlFor={fid("communicationAddress.contactNumber")} className={labelStyles}>Contact Number <Required /></label>
              <input required type="tel" inputMode="tel" autoComplete="tel" maxLength={16} {...a11y("communicationAddress.contactNumber")} value={form.communicationAddress.contactNumber} onChange={(e) => handleNestedChange("communicationAddress", "contactNumber", e.target.value)} className={inputClass("communicationAddress.contactNumber")} placeholder="+91 98765 43210" />
              <FieldError fieldKey="communicationAddress.contactNumber" message={fieldErrors["communicationAddress.contactNumber"]} />
            </div>
          </div>
        )}
      </div>

      {/* 5. Tax Details */}
      <div className={sectionStyles}>
        <div className="flex items-center space-x-2 mb-4">
          <CreditCard className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 className="text-xl font-semibold text-gray-900">5. Tax & Registration</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-8">
          <div>
            <label htmlFor={fid("taxDetails.panNumber")} className={labelStyles}>PAN Number <Required /></label>
            <input required pattern="[A-Z]{5}[0-9]{4}[A-Z]{1}" maxLength={10} {...a11y("taxDetails.panNumber")} value={form.taxDetails.panNumber} onChange={(e) => handleNestedChange("taxDetails", "panNumber", e.target.value.toUpperCase())} className={inputClass("taxDetails.panNumber", "uppercase font-medium")} placeholder="ABCDE1234F" />
            <FieldError fieldKey="taxDetails.panNumber" message={fieldErrors["taxDetails.panNumber"]} />
          </div>
          <div>
            <label htmlFor={fid("taxDetails.cinNumber")} className={labelStyles}>CIN Number {isCinRequired ? <Required /> : "(Optional)"}</label>
            <input required={isCinRequired} {...a11y("taxDetails.cinNumber")} value={form.taxDetails.cinNumber} onChange={(e) => handleNestedChange("taxDetails", "cinNumber", e.target.value.toUpperCase())} className={inputClass("taxDetails.cinNumber", "uppercase font-medium")} placeholder="L12345AA1234PLC123456" />
            <FieldError fieldKey="taxDetails.cinNumber" message={fieldErrors["taxDetails.cinNumber"]} />
          </div>
        </div>

        {/* GST Toggle (Premium Segmented UI) */}
        <YesNoToggle
          name="gstApplicable"
          question="GST Applicable?"
          value={form.taxDetails.gstApplicable}
          onChange={setGstApplicable}
          className="flex items-center justify-between mb-5 mt-6 border-t border-gray-100 pt-6"
        />

        {form.taxDetails.gstApplicable && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 bg-blue-50/50 p-5 rounded-xl border border-blue-100 mb-6 animate-in fade-in slide-in-from-top-2 duration-300">
            <div>
              <label htmlFor={fid("taxDetails.gstRegistrationType")} className={labelStyles}>Registration Type <Required /></label>
              <select required {...a11y("taxDetails.gstRegistrationType")} value={form.taxDetails.gstRegistrationType} onChange={(e) => handleNestedChange("taxDetails", "gstRegistrationType", e.target.value)} className={inputClass("taxDetails.gstRegistrationType")}>
                <option value="">Select Type</option><option value="registered">Regular</option><option value="composite">Composition</option>
              </select>
              <FieldError fieldKey="taxDetails.gstRegistrationType" message={fieldErrors["taxDetails.gstRegistrationType"]} />
            </div>
            <div>
              <label htmlFor={fid("taxDetails.gstNumber")} className={labelStyles}>GST Number <Required /></label>
              <input required {...a11y("taxDetails.gstNumber")} value={form.taxDetails.gstNumber} onChange={(e) => handleNestedChange("taxDetails", "gstNumber", e.target.value.toUpperCase())} className={inputClass("taxDetails.gstNumber", "uppercase font-medium")} placeholder="22AAAAA0000A1Z5" />
              <FieldError fieldKey="taxDetails.gstNumber" message={fieldErrors["taxDetails.gstNumber"]} />
            </div>
            <div className="md:col-span-2">
              <FileUploadBox fileKey="GST_CERTIFICATE" required {...documentProps} />
            </div>
          </div>
        )}

        {/* MSME Toggle */}
        <YesNoToggle
          name="msmeApplicable"
          question="MSME Applicable?"
          value={form.taxDetails.msmeApplicable}
          onChange={setMsmeApplicable}
          className="flex items-center justify-between mb-5 mt-4 border-t border-gray-100 pt-6"
        />

        {form.taxDetails.msmeApplicable && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 bg-blue-50/50 p-5 rounded-xl border border-blue-100 animate-in fade-in slide-in-from-top-2 duration-300">
            <div className="md:col-span-2">
              <label htmlFor={fid("taxDetails.msmeNumber")} className={labelStyles}>MSME Number <Required /></label>
              <input required {...a11y("taxDetails.msmeNumber")} value={form.taxDetails.msmeNumber} onChange={(e) => handleNestedChange("taxDetails", "msmeNumber", e.target.value.toUpperCase())} className={inputClass("taxDetails.msmeNumber", "uppercase font-medium")} placeholder="UDYAM-XX-00-0000000" />
              <FieldError fieldKey="taxDetails.msmeNumber" message={fieldErrors["taxDetails.msmeNumber"]} />
            </div>
            <div>
              <label htmlFor={fid("taxDetails.msmeType")} className={labelStyles}>MSME Type <Required /></label>
              <select required {...a11y("taxDetails.msmeType")} value={form.taxDetails.msmeType} onChange={(e) => handleNestedChange("taxDetails", "msmeType", e.target.value)} className={inputClass("taxDetails.msmeType")}>
                <option value="">Select Type</option><option value="micro">Micro</option><option value="small">Small</option><option value="medium">Medium</option>
              </select>
              <FieldError fieldKey="taxDetails.msmeType" message={fieldErrors["taxDetails.msmeType"]} />
            </div>
            <div>
              <label htmlFor={fid("taxDetails.msmeClass")} className={labelStyles}>MSME Class <Required /></label>
              <select required {...a11y("taxDetails.msmeClass")} value={form.taxDetails.msmeClass} onChange={(e) => handleNestedChange("taxDetails", "msmeClass", e.target.value)} className={inputClass("taxDetails.msmeClass")}>
                <option value="">Select Class</option><option value="manufacturing">Manufacturing</option><option value="service">Service</option><option value="trading">Trading</option>
              </select>
              <FieldError fieldKey="taxDetails.msmeClass" message={fieldErrors["taxDetails.msmeClass"]} />
            </div>
            <div className="md:col-span-2">
              <FileUploadBox fileKey="MSME_CERTIFICATE" required {...documentProps} />
            </div>
          </div>
        )}
      </div>

      {/* 6. BUSINESS DETAILS */}
      <div className={sectionStyles}>
        <div className="flex items-center space-x-2 mb-4">
          <Factory className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 className="text-xl font-semibold text-gray-900">6. Business Details</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-6">
          <div>
            <label htmlFor={fid("businessDetails.establishmentType")} className={labelStyles}>Establishment Type <Required /></label>
            <select required {...a11y("businessDetails.establishmentType")} value={form.businessDetails.establishmentType} onChange={(e) => { handleNestedChange("businessDetails", "establishmentType", e.target.value); clearFieldErrors("taxDetails.cinNumber"); }} className={inputClass("businessDetails.establishmentType")}>
              <option value="">Select Type</option>
              <option value="proprietorship">Proprietorship</option>
              <option value="partnership">Partnership</option>
              <option value="private_ltd">Private Limited</option>
              <option value="public_ltd">Public Limited</option>
              <option value="llp">LLP</option>
              <option value="trust">Trust</option>
              <option value="society">Society</option>
              <option value="other">Others</option>
            </select>
            <FieldError fieldKey="businessDetails.establishmentType" message={fieldErrors["businessDetails.establishmentType"]} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor={fid("businessDetails.keyProducts")} className={labelStyles}>Key Products <span className="text-xs font-normal text-gray-500">(Comma separated)</span> <Required /></label>
            <div className="relative">
              <Package className="w-4 h-4 text-gray-400 absolute left-3 top-3.5" aria-hidden="true" />
              <input required {...a11y("businessDetails.keyProducts")} placeholder="e.g. Pharmaceutical Supplies, Medical Equipment" value={form.businessDetails.keyProductsStr} onChange={(e) => { handleNestedChange("businessDetails", "keyProductsStr", e.target.value); clearFieldErrors("businessDetails.keyProducts"); }} className={inputClass("businessDetails.keyProducts", "pl-10")} />
            </div>
            <FieldError fieldKey="businessDetails.keyProducts" message={fieldErrors["businessDetails.keyProducts"]} />
          </div>
          <div className="md:col-span-2">
            <label htmlFor={fid("businessDetails.specificProducts")} className={labelStyles}>Specific Products <span className="text-xs font-normal text-gray-500">(Comma separated)</span> <Required /></label>
            <input required {...a11y("businessDetails.specificProducts")} placeholder="e.g. Surgical Gloves, Face Masks" value={form.businessDetails.specificProductsStr} onChange={(e) => { handleNestedChange("businessDetails", "specificProductsStr", e.target.value); clearFieldErrors("businessDetails.specificProducts"); }} className={inputClass("businessDetails.specificProducts")} />
            <FieldError fieldKey="businessDetails.specificProducts" message={fieldErrors["businessDetails.specificProducts"]} />
          </div>
        </div>

        {/* AGIHF Toggle */}
        <YesNoToggle
          name="hasRelationWithAGIHF"
          question="Has Relation with AGIHF?"
          value={form.businessDetails.hasRelationWithAGIHF}
          onChange={(related) => {
            handleNestedChange("businessDetails", "hasRelationWithAGIHF", related);
            if (!related) clearFieldErrors("businessDetails.relationDetails");
          }}
          className="flex items-center justify-between border-t border-gray-100 pt-6"
        />

        {form.businessDetails.hasRelationWithAGIHF && (
          <div className="mt-5 bg-blue-50/50 p-5 rounded-xl border border-blue-100 animate-in fade-in slide-in-from-top-2 duration-300">
            <label htmlFor={fid("businessDetails.relationDetails")} className={labelStyles}>Relation Details <Required /></label>
            <textarea required minLength={3} rows={2} {...a11y("businessDetails.relationDetails")} value={form.businessDetails.relationDetails} onChange={(e) => handleNestedChange("businessDetails", "relationDetails", e.target.value)} className={inputClass("businessDetails.relationDetails", "resize-none")} placeholder="Describe the nature of your relationship with AGIHF" />
            <FieldError fieldKey="businessDetails.relationDetails" message={fieldErrors["businessDetails.relationDetails"]} />
          </div>
        )}
      </div>

    </div>
  );
}

// ==========================================
// 5. SUB-COMPONENT: Documents & Applicant
// ==========================================
function DocumentsSection({ form, setForm, fieldErrors, clearFieldErrors, removeDocument, documentProps }: SectionProps) {
  const { a11y, inputClass } = fieldPropsFor(fieldErrors);

  const handleFlagChange = (flagName: DocumentFlagKey, checked: boolean) => {
    setForm((prev) => ({
      ...prev,
      documentFlags: { ...prev.documentFlags, [flagName]: checked },
    }));

    if (!checked) {
      const docConfig = OPTIONAL_DOCUMENTS.find((d) => d.flag === flagName);
      if (docConfig) removeDocument(docConfig.key);
    }
  };

  const handleApplicantChange = (field: keyof VendorFormState["applicant"], value: string) => {
    setForm((prev) => ({ ...prev, applicant: { ...prev.applicant, [field]: value } }));
    clearFieldErrors(`applicant.${field}`);
  };

  return (
    <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-gray-100 space-y-10">

      {/* SECTION 1: Checklist UI */}
      <section aria-labelledby="vendor-checklist-heading">
        <div className="flex items-center space-x-2 mb-5">
          <FileText className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 id="vendor-checklist-heading" className="text-xl font-semibold text-gray-900">7. Documents Checklist</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-gray-50/50 p-5 rounded-xl border border-gray-100">
          <div className="flex items-center space-x-3 text-sm p-2 rounded-lg bg-gray-100/50"><CheckCircle2 className="w-4 h-4 text-blue-600" aria-hidden="true" /><span className="font-medium text-gray-700">PAN Card <span aria-hidden="true">*</span><span className="sr-only">(required)</span></span></div>
          <div className="flex items-center space-x-3 text-sm p-2 rounded-lg bg-gray-100/50"><CheckCircle2 className="w-4 h-4 text-blue-600" aria-hidden="true" /><span className="font-medium text-gray-700">Cancelled Cheque <span aria-hidden="true">*</span><span className="sr-only">(required)</span></span></div>
          <div className="flex items-center space-x-3 text-sm p-2 rounded-lg bg-gray-100/50"><CheckCircle2 className="w-4 h-4 text-blue-600" aria-hidden="true" /><span className="font-medium text-gray-700">Declaration Form <span aria-hidden="true">*</span><span className="sr-only">(required)</span></span></div>

          {OPTIONAL_DOCUMENTS.map((doc) => (
            <label key={doc.key} className="flex items-center space-x-3 text-sm p-2 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer border border-transparent hover:border-gray-200">
              <input type="checkbox" checked={form.documentFlags[doc.flag]} onChange={(e) => handleFlagChange(doc.flag, e.target.checked)} className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500" />
              <span className="text-gray-700">{VENDOR_DOCUMENT_LABELS[doc.key]}</span>
            </label>
          ))}
        </div>
      </section>

      {/* SECTION 2: File Uploads */}
      <section aria-labelledby="vendor-uploads-heading">
        <div className="flex items-center space-x-2 mb-5">
          <UploadCloud className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 id="vendor-uploads-heading" className="text-xl font-semibold text-gray-900">8. Upload Files</h2>
        </div>
        <p className="text-xs text-gray-500 mb-4">Accepted formats: PDF, JPG, JPEG or PNG. Maximum {MAX_DOCUMENT_SIZE_LABEL} per document.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          <FileUploadBox fileKey="PAN_CARD" required {...documentProps} />
          <FileUploadBox fileKey="CANCELLED_CHEQUE" required {...documentProps} />
          <FileUploadBox fileKey="DECLARATION_FORM" required {...documentProps} />

          {/* GST and MSME certificates are uploaded in Section 5 when applicable. */}
          {OPTIONAL_DOCUMENTS.map((doc) =>
            form.documentFlags[doc.flag] && (
              <FileUploadBox key={doc.key} fileKey={doc.key} required {...documentProps} />
            )
          )}
        </div>
      </section>

      {/* SECTION 3: Applicant Details */}
      <section aria-labelledby="vendor-applicant-heading" className="border-t border-gray-100 pt-8">
        <div className="flex items-center space-x-2 mb-5">
          <User className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 id="vendor-applicant-heading" className="text-xl font-semibold text-gray-900">9. Applicant Details</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 bg-blue-50/30 p-6 rounded-xl border border-blue-50">
          <div>
            <label htmlFor={fid("applicant.applicantName")} className="block text-sm font-medium text-gray-700 mb-1.5">Applicant Name <Required /></label>
            <input required name="applicantName" autoComplete="name" {...a11y("applicant.applicantName")} value={form.applicant.applicantName} onChange={(e) => handleApplicantChange("applicantName", e.target.value)} className={inputClass("applicant.applicantName")} placeholder="Your full name" />
            <FieldError fieldKey="applicant.applicantName" message={fieldErrors["applicant.applicantName"]} />
          </div>
          <div>
            <label htmlFor={fid("applicant.authorisedPerson")} className="block text-sm font-medium text-gray-700 mb-1.5">Authorised Person <Required /></label>
            <input required name="authorisedPerson" {...a11y("applicant.authorisedPerson")} value={form.applicant.authorisedPerson} onChange={(e) => handleApplicantChange("authorisedPerson", e.target.value)} className={inputClass("applicant.authorisedPerson")} placeholder="Name of signatory" />
            <FieldError fieldKey="applicant.authorisedPerson" message={fieldErrors["applicant.authorisedPerson"]} />
          </div>
        </div>
      </section>

    </div>
  );
}
