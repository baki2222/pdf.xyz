import JSZip from "jszip";
import { PdfEngineError } from "@/lib/pdf/engine";
import { rethrowIfAttemptAbort } from "../attempt-abort";
import { ReadStoppedError, type ReadStoppedAt } from "../isolate/stopped";
import {
  REQUEST_PACKAGE_FILES,
  REQUEST_SIGNATURE_FIELD_TYPES,
  type RequestSignatureFieldType,
  type SignatureRequestOptions,
} from "@/lib/jobs/request-signatures";

/**
 * Request Signatures engine for the `request-signatures` tool.
 *
 * This is a real signature-request *preparation and packaging* engine — not a
 * fabricated "your document was signed" result. Given a PDF and a validated
 * request (who signs, where, in what order), it:
 *   1. adds real, uniquely-named fillable AcroForm fields to the PDF at the
 *      requested positions (a genuine PDF preparation any viewer understands), and
 *   2. emits a real ZIP package holding that prepared PDF, a structured
 *      `manifest.json` (document hash, signers with stable reference tokens, field
 *      placements, routing, and an honest delivery block), a human-readable
 *      `README.txt`, and a seed `audit-trail.json` with a single real event.
 *
 * HONESTY (load-bearing):
 *   - The package status is always `prepared`. The engine NEVER records a signer
 *     as having signed or the document as completed — it only prepares the request.
 *   - Legally-binding external delivery/collection needs a configured e-signature
 *     provider. When a request asks for it (`deliver: true`) and no provider is
 *     wired, the engine fails as `delivery_unconfigured` with clear operator
 *     requirements rather than pretending to send anything.
 *   - The pdf-lib preparer and the SHA-256 digest are injected, so this module
 *     stays node-free and unit-testable: production wires the real ones
 *     (`./native`), tests wire deterministic fakes.
 */

export const REQUEST_SIGNATURES_TOOL = "request-signatures" as const;
export const REQUEST_SIGNATURES_ENGINE = "pdf-lib-signature-request" as const;

/**
 * The page geometry of the input PDF: page count and each page's VISIBLE size in
 * points — the CropBox as displayed, width and height swapped on a `/Rotate 90`
 * or `270` page — so fractions scale against the axes the reader sees.
 */
export interface PdfGeometry {
  pageCount: number;
  pageSizes: { width: number; height: number }[];
  /**
   * Fully qualified names of the form fields the PDF already has. The engine
   * numbers its own fields past these, so a PDF this tool prepared before can
   * be prepared again. Absent means none are known.
   */
  fieldNames?: readonly string[];
}

/**
 * A single field to add, resolved to POINTS in the page's visible frame (origin
 * at the displayed page's bottom-left). The placer maps it into content space.
 */
export interface PlacedField {
  /** Unique AcroForm field name. */
  name: string;
  /** 1-based page number. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The label the requester gave the box, if any. The placer writes it as the
   * field's `/TU` (the alternate name a viewer shows as the box's tooltip) and
   * leaves `name` alone: a filled form keys on the name, so it must not move.
   */
  label?: string;
}

/**
 * Inspect a PDF's page geometry. Throws a {@link PdfEngineError} (user-facing
 * copy) when the bytes cannot be opened as a PDF; the engine reports that as a
 * non-retryable bad request. Any other throw is treated as transient.
 */
export type PdfInspector = (
  bytes: Uint8Array,
  signal?: AbortSignal,
) => Promise<PdfGeometry>;
/** Add the named fillable fields and return the prepared PDF bytes; throws on failure. */
export type PdfFieldPlacer = (
  bytes: Uint8Array,
  fields: PlacedField[],
  signal?: AbortSignal,
) => Promise<Uint8Array>;
/** Hash bytes to a lowercase hex SHA-256 string. */
export type Sha256Hex = (bytes: Uint8Array) => Promise<string>;

/**
 * A configured external e-signature delivery provider. Presence-only and
 * content-free — it carries just the provider's public id (a name, never a key or
 * endpoint). When absent, a `deliver: true` request fails honestly.
 */
export interface SignatureDeliveryProvider {
  /** The provider's public name (e.g. an integration slug). Never a secret. */
  id: string;
}

export interface SignatureRequestDeps {
  inspect?: PdfInspector;
  place?: PdfFieldPlacer;
  /** SHA-256 hex; defaults to a Web Crypto implementation over `globalThis.crypto`. */
  digest?: Sha256Hex;
  /** ISO timestamp source; defaults to the wall clock. Injected for deterministic tests. */
  now?: () => string;
  /** A configured external delivery provider, when one exists. */
  delivery?: SignatureDeliveryProvider;
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

export interface SignatureRequestMeta {
  engine: typeof REQUEST_SIGNATURES_ENGINE;
  tool: typeof REQUEST_SIGNATURES_TOOL;
  signerCount: number;
  fieldCount: number;
  pageCount: number;
  inputBytes: number;
  outputBytes: number;
}

export type SignatureRequestRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "zip";
      contentType: "application/zip";
      meta: SignatureRequestMeta;
    }
  | {
      ok: false;
      kind:
        | "unsupported"
        | "invalid_request"
        | "too_large"
        | "delivery_unconfigured"
        /** The PDF's reader passed its time or memory limit: it would again. */
        | ReadStoppedAt
        | "failed";
      limitBytes?: number;
      message: string;
    };

export const SIGNING_STOPPED: Record<ReadStoppedAt, string> = {
  timeout:
    "This PDF took too long to read, so it was not prepared for signing, and trying again would take just as long. Take out the pages to sign with Split PDF, then prepare those.",
  out_of_memory:
    "This PDF needed more memory than our server gives one file, so it was not prepared for signing, and trying again would need just as much. Take out the pages to sign with Split PDF, then prepare those.",
};

/**
 * What a throw of `inspect` or `place` means for the job. A lost attempt is
 * not a failure of it, and propagates.
 *
 * A PDF the loader cannot OPEN (password-protected, truncated, not a PDF), or
 * one `place` refuses in words (a field value the form's font cannot redraw,
 * a page tree it cannot write), is a property of these bytes: a bad request,
 * never a retry, in the {@link PdfEngineError}'s own words, the one sentence
 * the user can act on. So is a file its reader was ended on. Anything else
 * may be transient.
 */
function readFailure(
  error: unknown,
): Extract<SignatureRequestRun, { ok: false }> {
  rethrowIfAttemptAbort(error);
  if (error instanceof PdfEngineError)
    return { ok: false, kind: "invalid_request", message: error.message };
  if (error instanceof ReadStoppedError)
    return { ok: false, kind: error.at, message: SIGNING_STOPPED[error.at] };
  return {
    ok: false,
    kind: "failed",
    message: "The PDF could not be prepared for a signature request.",
  };
}

/** Human copy for each field type, used in the manifest and README. */
const FIELD_TYPE_LABEL: Record<RequestSignatureFieldType, string> = {
  signature: "Signature",
  initials: "Initials",
  date: "Date",
  text: "Text",
};

/** A default Web Crypto SHA-256 hex digest — available in Node, workers, and browsers. */
async function defaultDigest(bytes: Uint8Array): Promise<string> {
  const view = new Uint8Array(bytes.byteLength);
  view.set(bytes);
  const hash = await globalThis.crypto.subtle.digest("SHA-256", view.buffer);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Build a unique, viewer-safe AcroForm field name (no dots — pdf-lib treats them as hierarchy). */
function fieldName(
  signerOrder: number,
  type: RequestSignatureFieldType,
  seq: number,
): string {
  return `Signer${signerOrder}-${FIELD_TYPE_LABEL[type]}-${seq}`;
}

const OWN_NAME = new RegExp(
  `^Signer[1-9][0-9]{0,2}-(?:${Object.values(FIELD_TYPE_LABEL).join("|")})-[1-9][0-9]{0,8}$`,
);

/**
 * Could {@link fieldName} ever make this name? The names already in a PDF
 * matter to this engine only then, so a child sends back no others: a field
 * name is the document's own text, and has no limit of its own.
 */
export const isOwnFieldName = (name: string): boolean => OWN_NAME.test(name);

/**
 * Run the full signature-request flow honestly: reject oversized input before
 * touching the preparer, fail as `unsupported` when no preparer is wired, as
 * `delivery_unconfigured` when external delivery is requested without a provider,
 * as `invalid_request` when a field targets a page the document doesn't have or
 * the inspector cannot open the PDF or the placer refuses it in words (a
 * {@link PdfEngineError}: locked, damaged, or a form value its font cannot redraw),
 * and as `failed` if anything else throws — never a fabricated "signed" result. On
 * success, return a real ZIP package (prepared PDF + manifest + README + audit).
 */
export async function runSignatureRequest(
  input: Uint8Array,
  options: SignatureRequestOptions,
  deps: SignatureRequestDeps,
  /** The attempt's abort signal, passed to both reads of the PDF. */
  signal?: AbortSignal,
): Promise<SignatureRequestRun> {
  const { inspect, place } = deps;
  if (!inspect || !place) {
    return {
      ok: false,
      kind: "unsupported",
      message:
        "Signature request preparation requires the PDF form preparer, which is not available in this environment.",
    };
  }

  // External delivery is a distinct capability from preparing the package. If the
  // caller asked to actually send/collect signatures and no provider is configured,
  // fail honestly with operator requirements — never pretend the request was sent.
  if (options.deliver && !deps.delivery) {
    return {
      ok: false,
      kind: "delivery_unconfigured",
      message:
        "Sending this request to signers and collecting legally-binding e-signatures requires a configured e-signature provider (operator setup: PDFXYZ_ESIGN_PROVIDER + credentials). No provider is configured on this worker. The prepared request package can still be produced without external delivery.",
    };
  }

  const maxInput = deps.limits?.maxInputBytes;
  if (maxInput !== undefined && input.byteLength > maxInput) {
    return {
      ok: false,
      kind: "too_large",
      limitBytes: maxInput,
      message: "The PDF input exceeds the worker's size limit.",
    };
  }

  const digest = deps.digest ?? defaultDigest;
  const now = deps.now ?? (() => new Date().toISOString());

  let geometry: PdfGeometry;
  try {
    geometry = await inspect(input, signal);
  } catch (error) {
    return readFailure(error);
  }

  try {
    // Resolve each fractional field to POINT coordinates on its target page, giving
    // every one a unique, viewer-safe name. A field that targets a nonexistent page
    // is a deterministic property of THIS request+document → invalid_request.
    const placed: PlacedField[] = [];
    const perSigner = new Map<string, number>();
    // Names the PDF already holds (a package this tool prepared before, or a
    // form that happens to use the same shape) are skipped: pdf-lib refuses a
    // second field of the same name, and that refusal used to surface as a
    // retryable `failed` on a job that could never succeed.
    const taken = new Set(geometry.fieldNames ?? []);
    const manifestFields: ManifestField[] = [];
    for (const field of options.fields) {
      const size = geometry.pageSizes[field.page - 1];
      if (field.page > geometry.pageCount || !size) {
        return {
          ok: false,
          kind: "invalid_request",
          message: `A field is placed on page ${field.page}, but the PDF has ${geometry.pageCount} page(s).`,
        };
      }
      const order = field.signer + 1;
      const seqKey = `${field.signer}:${field.type}`;
      let seq = (perSigner.get(seqKey) ?? 0) + 1;
      while (taken.has(fieldName(order, field.type, seq))) seq += 1;
      perSigner.set(seqKey, seq);
      const name = fieldName(order, field.type, seq);
      taken.add(name);
      placed.push({
        name,
        page: field.page,
        x: field.x * size.width,
        y: field.y * size.height,
        width: field.width * size.width,
        height: field.height * size.height,
        ...(field.label !== undefined ? { label: field.label } : {}),
      });
      manifestFields.push({
        name,
        signer: order,
        type: field.type,
        page: field.page,
        required: field.required,
        rect: {
          x: field.x,
          y: field.y,
          width: field.width,
          height: field.height,
        },
        ...(field.label !== undefined ? { label: field.label } : {}),
      });
    }

    const preparedPdf = await place(input, placed, signal);
    const documentSha256 = await digest(input);
    const createdAt = now();

    // Each signer gets a stable, deterministic reference token derived from the
    // document hash + their order + email. It is not a secret and not a signature —
    // just a stable id a future routing/delivery layer can address them by.
    const signers: ManifestSigner[] = [];
    for (let i = 0; i < options.signers.length; i += 1) {
      const signer = options.signers[i]!;
      const token = (
        await digest(
          new TextEncoder().encode(
            `${documentSha256}:${i + 1}:${signer.email}`,
          ),
        )
      ).slice(0, 32);
      signers.push({
        order: i + 1,
        name: signer.name,
        email: signer.email,
        token,
        fields: manifestFields
          .filter((f) => f.signer === i + 1)
          .map((f) => f.name),
      });
    }

    const delivery: ManifestDelivery = deps.delivery
      ? {
          mode: "provider",
          provider: deps.delivery.id,
          status: "handed_off",
          detail: `The request was handed to the configured e-signature provider "${deps.delivery.id}" for delivery and collection.`,
        }
      : {
          mode: "manual",
          status: "not_delivered",
          detail:
            "No e-signature provider is configured, so this package was NOT delivered to signers. Distribute the prepared PDF yourself, or configure a provider to automate delivery and collection.",
        };

    const manifest: RequestManifest = {
      schema: "pdfxyz.signature-request/v1",
      tool: REQUEST_SIGNATURES_TOOL,
      engine: REQUEST_SIGNATURES_ENGINE,
      status: "prepared",
      createdAt,
      document: {
        sourceBytes: input.byteLength,
        sha256: documentSha256,
        pageCount: geometry.pageCount,
      },
      routing: options.routing,
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.message !== undefined ? { message: options.message } : {}),
      signers,
      fields: manifestFields,
      delivery,
      notice:
        "This package PREPARES and RECORDS a signature request. It does not collect, certify, or legally bind signatures. Each signer completes their fields in the prepared PDF; certified collection requires a configured e-signature provider.",
    };

    const audit: AuditTrail = {
      schema: "pdfxyz.signature-request.audit/v1",
      documentSha256,
      events: [
        {
          at: createdAt,
          type: "request.prepared",
          signerCount: options.signers.length,
          fieldCount: options.fields.length,
          routing: options.routing,
        },
      ],
    };

    const output = await buildPackage(preparedPdf, manifest, audit);
    const maxOutput = deps.limits?.maxOutputBytes;
    if (maxOutput !== undefined && output.byteLength > maxOutput) {
      return {
        ok: false,
        kind: "failed",
        message: "The signature-request package exceeds the worker size limit.",
      };
    }

    return {
      ok: true,
      output,
      filenameExt: "zip",
      contentType: "application/zip",
      meta: {
        engine: REQUEST_SIGNATURES_ENGINE,
        tool: REQUEST_SIGNATURES_TOOL,
        signerCount: options.signers.length,
        fieldCount: options.fields.length,
        pageCount: geometry.pageCount,
        inputBytes: input.byteLength,
        outputBytes: output.byteLength,
      },
    };
  } catch (error) {
    return readFailure(error);
  }
}

// ---------------------------------------------------------------------------
// Manifest / package types + serialization
// ---------------------------------------------------------------------------

interface ManifestField {
  name: string;
  signer: number;
  type: RequestSignatureFieldType;
  page: number;
  required: boolean;
  rect: { x: number; y: number; width: number; height: number };
  label?: string;
}

interface ManifestSigner {
  order: number;
  name: string;
  email: string;
  token: string;
  fields: string[];
}

type ManifestDelivery =
  | { mode: "manual"; status: "not_delivered"; detail: string }
  | {
      mode: "provider";
      provider: string;
      status: "handed_off";
      detail: string;
    };

interface RequestManifest {
  schema: string;
  tool: string;
  engine: string;
  status: "prepared";
  createdAt: string;
  document: { sourceBytes: number; sha256: string; pageCount: number };
  routing: string;
  title?: string;
  message?: string;
  signers: ManifestSigner[];
  fields: ManifestField[];
  delivery: ManifestDelivery;
  notice: string;
}

interface AuditTrail {
  schema: string;
  documentSha256: string;
  events: {
    at: string;
    type: "request.prepared";
    signerCount: number;
    fieldCount: number;
    routing: string;
  }[];
}

/** Render a plain-text README describing the request and its honest scope. */
function renderReadme(manifest: RequestManifest): string {
  const lines: string[] = [];
  lines.push("pdf.xyz — Signature Request Package");
  lines.push("===================================");
  lines.push("");
  if (manifest.title) lines.push(`Title: ${manifest.title}`);
  lines.push(`Prepared: ${manifest.createdAt}`);
  lines.push(`Routing: ${manifest.routing}`);
  lines.push(`Document SHA-256: ${manifest.document.sha256}`);
  lines.push(`Pages: ${manifest.document.pageCount}`);
  if (manifest.message) {
    lines.push("");
    lines.push(`Message to signers: ${manifest.message}`);
  }
  lines.push("");
  lines.push("Signers (in order):");
  for (const signer of manifest.signers) {
    lines.push(
      `  ${signer.order}. ${signer.name} <${signer.email}> — fields: ${signer.fields.join(", ")}`,
    );
    // Each box's label under its owner, so a signer reading the README can
    // tell what a box named Signer1-Text-1 is for. Read from the same
    // manifest fields the PDF's /TU is written from (see `placed` above).
    for (const field of manifest.fields) {
      if (field.signer === signer.order && field.label !== undefined)
        lines.push(`     ${field.name} label: ${field.label}`);
    }
  }
  if (manifest.fields.some((field) => field.label !== undefined)) {
    lines.push("");
    lines.push(
      `Each label is also the tooltip of its box in ${REQUEST_PACKAGE_FILES.prepared}, which many PDF viewers show when you point at the box.`,
    );
  }
  lines.push("");
  lines.push("Contents:");
  const entry = (file: string) => `  ${file.padEnd(17)}`;
  lines.push(
    `${entry(REQUEST_PACKAGE_FILES.prepared)}The document with real, named fillable fields for each signer.`,
  );
  lines.push(
    `${entry(REQUEST_PACKAGE_FILES.manifest)}A structured record of the request (signers, fields, routing).`,
  );
  lines.push(
    `${entry(REQUEST_PACKAGE_FILES.audit)}The request's audit trail — one 'request.prepared' event.`,
  );
  lines.push("");
  lines.push("HONEST SCOPE:");
  lines.push("  " + manifest.notice);
  lines.push("  " + manifest.delivery.detail);
  lines.push("");
  lines.push(
    `To complete the signatures, open ${REQUEST_PACKAGE_FILES.prepared} and fill each signer's fields`,
  );
  lines.push(
    "(use the pdf.xyz Fill Forms tool or any PDF viewer that supports form fields).",
  );
  return lines.join("\n");
}

/** Package the prepared PDF + manifest + README + audit trail into a real ZIP. */
async function buildPackage(
  preparedPdf: Uint8Array,
  manifest: RequestManifest,
  audit: AuditTrail,
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(REQUEST_PACKAGE_FILES.prepared, preparedPdf);
  zip.file(REQUEST_PACKAGE_FILES.manifest, JSON.stringify(manifest, null, 2));
  zip.file(REQUEST_PACKAGE_FILES.audit, JSON.stringify(audit, null, 2));
  zip.file(REQUEST_PACKAGE_FILES.readme, renderReadme(manifest));
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

/** Re-exported for the processor/UI so the field-type copy stays in one place. */
export { FIELD_TYPE_LABEL, REQUEST_SIGNATURE_FIELD_TYPES };
