// @vitest-environment jsdom
/**
 * Protect PDF's permission switches, driven as a person drives them, through
 * the REAL local-dev adapter (job-option parser, processor, engine with its
 * /P read-back). The one stand-in is the qpdf binary: it records what it was
 * asked and writes an /Encrypt dictionary whose /P the test chooses.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { tools } from "@/lib/tools/catalog";
import { buildWorkerStatus } from "@/lib/workers/status";
import { createLocalDevAdapter } from "@/lib/workers/local-dev";
import { DevWorkerStore } from "@/lib/workers/store";
import { disabledSoundnessGate } from "@/lib/workers/soundness/gate";
import { disabledArtifactManifestGate } from "@/lib/workers/artifacts/gate";
import type {
  QpdfProtectInput,
  QpdfRunner,
} from "@/lib/workers/pdf-security/engine";
import {
  ALL_PERMISSIONS_ALLOWED,
  PDF_PERMISSION_BITS,
  PDF_PERMISSION_KEYS,
  type PdfPermissions,
} from "@/lib/jobs/pdf-permissions";
import { dropSheetsLive } from "@/tests/drop-sheets-live";
import { PDF_PERMISSIONS } from "@/lib/jobs/pdf-permission-labels";
import { AES128_PASSWORD_CHARSET_MESSAGE } from "@/lib/jobs/pdf-security";
import { permissionsForWorker } from "./low-print-choice";
import {
  CONFIRM_PASSWORD_FIRST,
  PASSWORDS_DIFFER,
  PdfSecurityWorkerPanel,
} from "./pdf-security-worker-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const enc = (s: string) => new TextEncoder().encode(s);
const PLAIN = enc(
  `%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n${"0".repeat(64)}\n%%EOF\n`,
);

function pFor(perms: PdfPermissions): number {
  let p = -4;
  for (const key of PDF_PERMISSION_KEYS)
    if (key === "print" && perms.print === "low") p &= ~(1 << 11);
    else if (!perms[key])
      for (const bit of PDF_PERMISSION_BITS[key]) p &= ~(1 << (bit - 1));
  return p;
}

function encryptedWithP(p: number): Uint8Array {
  return enc(
    `%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n9 0 obj\n<< /Filter /Standard /V 5 /R 6 /P ${p} >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n${"0".repeat(64)}\n%%EOF\n`,
  );
}

/**
 * A worker over `fetch`. `writeP` decides the /P the "qpdf" output carries
 * from what it was asked; `asked` collects each protect call.
 */
function answerWithLocalWorker(
  writeP: (asked: QpdfProtectInput) => number,
  protectLowPrint = false,
): QpdfProtectInput[] {
  const asked: QpdfProtectInput[] = [];
  const outputs = new Set<Uint8Array>();
  const qpdf: QpdfRunner = {
    isEncrypted: async (b) => outputs.has(b),
    requiresPassword: async (b) =>
      outputs.has(b) ? "needs-password" : "not-encrypted",
    protect: async (_bytes, opts) => {
      asked.push(opts);
      const out = encryptedWithP(writeP(opts));
      outputs.add(out);
      return out;
    },
    unlock: async () => ({ ok: true, output: PLAIN }),
  };
  const store = new DevWorkerStore();
  const adapter = createLocalDevAdapter({
    store,
    pdfSecurityDeps: { qpdf },
    // The soundness/manifest gates parse real PDFs; these fixtures are
    // structural stand-ins for qpdf output, so the gates are steered off.
    soundness: disabledSoundnessGate(),
    artifactManifest: disabledArtifactManifestGate(),
  });
  const status = {
    ...buildWorkerStatus("local-dev", undefined, undefined, {}, true),
    protectLowPrint,
  };
  const json = (value: unknown, code = 200) =>
    new Response(JSON.stringify(value), { status: code });
  const reply = <T,>(
    out:
      | { ok: true; status: number; value: T }
      | { ok: false; error: { status: number; body: unknown } },
  ) =>
    out.ok
      ? json(out.value, out.status)
      : json(out.error.body, out.error.status);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string, init?: { method?: string; body?: ArrayBuffer }) => {
        const body = init?.body ? new Uint8Array(init.body) : new Uint8Array();
        const parsed = () => JSON.parse(new TextDecoder().decode(body));
        if (url === "/api/worker/status") return json(status);
        if (url === "/api/uploads" && init?.method === "POST")
          return reply(await adapter.createUploadSession(parsed()));
        const upload = /^\/api\/uploads\/local\/([^/]+)$/.exec(url);
        if (upload && init?.method === "PUT") {
          const put = store.putBytes(upload[1]!, body);
          return put.ok ? json({}) : json({ error: put.reason }, 400);
        }
        if (url === "/api/jobs" && init?.method === "POST")
          return reply(await adapter.createJob(parsed()));
        const job = /^\/api\/jobs\/([^/?]+)$/.exec(url);
        if (job) return reply(await adapter.getJob(job[1]!));
        const artifact = /^\/api\/artifacts\/local\/([^/]+)$/.exec(url);
        if (artifact) {
          const got = store.retrieveArtifact(artifact[1]!);
          return got.lifecycle === "live"
            ? new Response(got.artifact.bytes.slice().buffer as ArrayBuffer)
            : json({}, 404);
        }
        throw new Error(`unexpected request in test: ${url}`);
      },
    ),
  );
  return asked;
}

const protectTool = tools.find((t) => t.slug === "protect-pdf")!;

async function fillForm({ confirm = true }: { confirm?: boolean } = {}) {
  const { container } = render(
    <InToolPage tool={protectTool}>
      <PdfSecurityWorkerPanel tool={protectTool} />
    </InToolPage>,
  );
  await runButton();
  await dropSheetsLive();
  const input = container.querySelector('input[type="file"]');
  expect(input, "the panel offers a file picker").not.toBeNull();
  fireEvent.drop(input!.closest("label")!, {
    dataTransfer: {
      files: [
        new File([PLAIN.slice().buffer as ArrayBuffer], "contract.pdf", {
          type: "application/pdf",
        }),
      ],
    },
  });
  // Read and asserted in one go. The chip is drawn twice: on its own, then
  // inside its box when that chunk arrives (`chosen-file-target.tsx`), and
  // `await findByText` can hand back the first one just as it goes.
  await waitFor(() =>
    expect(screen.getByText("contract.pdf")).toBeInTheDocument(),
  );
  fireEvent.change(await screen.findByLabelText("New password"), {
    target: { value: "open-sesame" },
  });
  if (confirm)
    fireEvent.change(await screen.findByLabelText("Confirm password"), {
      target: { value: "open-sesame" },
    });
  return container;
}

/** Type the owner password a second time, as the panel asks. */
function confirmOwner(value: string) {
  fireEvent.change(screen.getByLabelText("Confirm owner password"), {
    target: { value },
  });
}

const runButton = () => screen.findByRole("button", { name: /encrypt pdf/i });

describe("Protect PDF: permissions", { timeout: 30_000 }, () => {
  it("every box starts ticked, and with none unticked no owner password is asked for or sent", async () => {
    const asked = answerWithLocalWorker(() => -4);
    await fillForm();
    for (const info of PDF_PERMISSIONS)
      expect(
        screen.getByRole("checkbox", { name: new RegExp(info.label) }),
      ).toBeChecked();
    expect(screen.queryByLabelText("Owner password")).toBeNull();
    const run = await runButton();
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(run);
    await screen.findByText("Your PDF is protected and ready.", undefined, {
      timeout: 10_000,
    });
    expect(asked).toHaveLength(1);
    // Single-password protection, exactly as before.
    expect(asked[0]!.ownerPassword).toBe("open-sesame");
    expect(asked[0]!.permissions).toEqual(ALL_PERMISSIONS_ALLOWED);
  });

  // Review 2026-12-06 (mutant M6): the strength line must never block. A
  // weak password that matches its confirmation leaves Encrypt PDF on, and
  // the job goes with it; the line is only advice.
  it("a weak new password is named Weak and never turns Encrypt PDF off (audit protect-pdf#5)", async () => {
    const asked = answerWithLocalWorker(() => -4);
    await fillForm();
    for (const label of ["New password", "Confirm password"])
      fireEvent.change(screen.getByLabelText(label), {
        target: { value: "a" },
      });
    expect(
      document.getElementById("pdf-security-password-strength"),
    ).toHaveTextContent(/^Weak password/);
    const run = await runButton();
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(run);
    await screen.findByText("Your PDF is protected and ready.", undefined, {
      timeout: 10_000,
    });
    expect(asked).toHaveLength(1);
  });

  it("unticking Printing and Copying asks for a DIFFERENT owner password, then sends both restrictions", async () => {
    const asked = answerWithLocalWorker((opts) => pFor(opts.permissions!));
    await fillForm();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Printing/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Copying/ }));
    const owner = await screen.findByLabelText("Owner password");
    const run = await runButton();
    expect(run).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(owner, { target: { value: "open-sesame" } });
    expect(run).toHaveAttribute("aria-disabled", "true");
    expect(
      document.getElementById("pdf-security-owner-password-hint"),
    ).toHaveTextContent(/different password/i);
    fireEvent.change(owner, { target: { value: "owner-sesame" } });
    confirmOwner("owner-sesame");
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(run);
    await screen.findByText("Your PDF is protected and ready.", undefined, {
      timeout: 10_000,
    });
    expect(asked[0]!.ownerPassword).toBe("owner-sesame");
    expect(asked[0]!.permissions).toEqual({
      ...ALL_PERMISSIONS_ALLOWED,
      print: false,
      copy: false,
    });
  });

  it("a qpdf whose output still allows printing is refused — no 'protected and ready'", async () => {
    answerWithLocalWorker(() => -4);
    await fillForm();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Printing/ }));
    fireEvent.change(await screen.findByLabelText("Owner password"), {
      target: { value: "owner-sesame" },
    });
    confirmOwner("owner-sesame");
    const run = await runButton();
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(run);
    await waitFor(
      () =>
        expect(screen.queryByText(/could not|couldn.t|failed/i)).not.toBeNull(),
      { timeout: 10_000 },
    );
    expect(screen.queryByText("Your PDF is protected and ready.")).toBeNull();
  });

  // Audit protect-pdf#4.
  it("low quality printing is offered under Printing on a worker that proves it, needs the owner password, and is what qpdf is asked for", async () => {
    const asked = answerWithLocalWorker(
      (opts) => pFor(opts.permissions!),
      true,
    );
    await fillForm();
    const low = screen.getByRole("checkbox", { name: /^Low quality only/ });
    expect(low).not.toBeChecked();
    fireEvent.click(low);
    expect(low).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^Printing/ })).toBeChecked();
    fireEvent.change(await screen.findByLabelText("Owner password"), {
      target: { value: "owner-sesame" },
    });
    confirmOwner("owner-sesame");
    const run = await runButton();
    await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(run);
    await screen.findByText("Your PDF is protected and ready.", undefined, {
      timeout: 10_000,
    });
    expect(asked[0]!.permissions).toEqual({
      ...ALL_PERMISSIONS_ALLOWED,
      print: "low",
    });
    // With no printing at all there is no quality to choose.
    fireEvent.click(screen.getByRole("checkbox", { name: /^Printing/ }));
    expect(screen.queryByRole("checkbox", { name: /^Low quality/ })).toBeNull();
  });

  it("CONTROL: a worker that does not prove it offers no low quality box", async () => {
    answerWithLocalWorker(() => -4);
    await fillForm();
    expect(screen.queryByRole("checkbox", { name: /^Low quality/ })).toBeNull();
  });

  it("a choice the worker stops taking becomes no printing, never full printing", () => {
    const low = { ...ALL_PERMISSIONS_ALLOWED, print: "low" as const };
    expect(permissionsForWorker(low, true).print).toBe("low");
    expect(permissionsForWorker(low, false).print).toBe(false);
    expect(permissionsForWorker(ALL_PERMISSIONS_ALLOWED, false).print).toBe(
      true,
    );
  });

  it("accessibility is ticked and cannot be unticked, and says why", async () => {
    answerWithLocalWorker(() => -4);
    await fillForm();
    const box = screen.getByRole("checkbox", { name: /accessibility/i });
    expect(box).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(box.closest("label")).toHaveTextContent(/AES encryption/);
  });

  it("form filling follows comments: inert while comments are allowed, free once they are not", async () => {
    answerWithLocalWorker(() => -4);
    await fillForm();
    const forms = screen.getByRole("checkbox", { name: /^Filling in forms/ });
    expect(forms).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(forms);
    expect(forms).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Adding comments/ }));
    expect(forms).not.toHaveAttribute("aria-disabled");
    fireEvent.click(forms);
    expect(forms).not.toBeChecked();
  });
});

// Audit #12 (2026-11-06): the panel let a Bangla password go out at AES-128,
// where the PDF stores passwords in PDFDocEncoding; the file came back
// "protected" with a password most readers would not accept as typed.
describe(
  "Protect PDF: an AES-128 password must be PDFDocEncoding",
  { timeout: 30_000 },
  () => {
    const BANGLA = String.fromCodePoint(0x09aa, 0x09be, 0x09b8, 0x0993, 0x09df);

    it("blocks a Bangla password at AES-128 in words, and lets it through at AES-256", async () => {
      const asked = answerWithLocalWorker(() => -4);
      await fillForm();
      fireEvent.change(screen.getByLabelText("New password"), {
        target: { value: BANGLA },
      });
      fireEvent.change(screen.getByLabelText("Confirm password"), {
        target: { value: BANGLA },
      });
      fireEvent.click(screen.getByRole("radio", { name: /AES-128/ }));
      const run = await runButton();
      await waitFor(() => expect(run).toHaveAttribute("aria-disabled", "true"));
      expect(
        screen.getByText(
          new RegExp(AES128_PASSWORD_CHARSET_MESSAGE.slice(0, 40)),
        ),
      ).toBeInTheDocument();
      fireEvent.click(run);
      expect(asked).toHaveLength(0);

      // Positive control: the same password at AES-256 runs.
      fireEvent.click(screen.getByRole("radio", { name: /AES-256/ }));
      await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
      fireEvent.click(run);
      await screen.findByText("Your PDF is protected and ready.", undefined, {
        timeout: 10_000,
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]!.keyLength).toBe(256);
    });

    // Review of audit #12: the owner-password half of the panel's check had
    // no test, so a Cyrillic owner password could go out at AES-128 and be
    // refused only after the upload.
    it("blocks a Cyrillic owner password at AES-128 before upload, and lets a Latin one through", async () => {
      const asked = answerWithLocalWorker((opts) => pFor(opts.permissions!));
      await fillForm();
      fireEvent.click(screen.getByRole("radio", { name: /AES-128/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /^Printing/ }));
      const owner = await screen.findByLabelText("Owner password");
      const cyrillic = String.fromCodePoint(0x043f, 0x0430, 0x0440, 0x043e);
      fireEvent.change(owner, { target: { value: cyrillic } });
      confirmOwner(cyrillic);
      const run = await runButton();
      await waitFor(() => expect(run).toHaveAttribute("aria-disabled", "true"));
      expect(
        document.getElementById("pdf-security-password-hint"),
      ).toHaveTextContent(AES128_PASSWORD_CHARSET_MESSAGE);
      fireEvent.click(run);
      expect(asked).toHaveLength(0);

      // Positive control: a Latin owner password at the same strength runs.
      fireEvent.change(owner, { target: { value: "owner-sesame" } });
      confirmOwner("owner-sesame");
      await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
      fireEvent.click(run);
      await screen.findByText("Your PDF is protected and ready.", undefined, {
        timeout: 10_000,
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]!.keyLength).toBe(128);
      expect(asked[0]!.ownerPassword).toBe("owner-sesame");
    });
  },
);

// Audit protect-pdf#3 (2026-11-06): the new password was typed once, into a
// masked field, and "can't be recovered". One typo and the protected file
// opens for nobody, its source gone with the link. iLovePDF, Smallpdf and
// Adobe ask twice; so does this panel now, for the owner password too.
describe(
  "Protect PDF: each password is typed twice",
  { timeout: 30_000 },
  () => {
    it("Run waits for the open password to be confirmed, and a mismatch says so", async () => {
      const asked = answerWithLocalWorker(() => -4);
      await fillForm({ confirm: false });
      const run = await runButton();
      const confirm = await screen.findByLabelText("Confirm password");
      expect(confirm).toHaveAttribute("type", "password");
      await waitFor(() => expect(run).toHaveAttribute("aria-disabled", "true"));
      expect(run).toHaveAccessibleDescription(CONFIRM_PASSWORD_FIRST);

      // Mid-typing, a shorter confirmation is not yet a mismatch: no alert
      // interrupts, and Run's reason stays the live state.
      const hint = () =>
        document.getElementById("pdf-security-password-confirm-hint");
      fireEvent.change(confirm, { target: { value: "open-sesam" } });
      expect(hint()).not.toHaveTextContent(PASSWORDS_DIFFER);
      expect(hint()).not.toHaveAttribute("role", "alert");
      expect(run).toHaveAccessibleDescription(CONFIRM_PASSWORD_FIRST);
      // Leaving the field says it.
      fireEvent.blur(confirm);
      expect(hint()).toHaveTextContent(PASSWORDS_DIFFER);
      expect(hint()).toHaveAttribute("role", "alert");
      expect(run).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(run);
      expect(asked).toHaveLength(0);

      fireEvent.change(confirm, { target: { value: "open-sesame" } });
      expect(
        document.getElementById("pdf-security-password-confirm-hint"),
      ).not.toHaveTextContent(PASSWORDS_DIFFER);
      await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
      fireEvent.click(run);
      await screen.findByText("Your PDF is protected and ready.", undefined, {
        timeout: 10_000,
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]!.userPassword).toBe("open-sesame");
    });

    it("the owner password is confirmed too before restrictions are sent", async () => {
      const asked = answerWithLocalWorker((opts) => pFor(opts.permissions!));
      await fillForm();
      fireEvent.click(screen.getByRole("checkbox", { name: /^Printing/ }));
      fireEvent.change(await screen.findByLabelText("Owner password"), {
        target: { value: "owner-sesame" },
      });
      const run = await runButton();
      const confirm = screen.getByLabelText("Confirm owner password");
      // As long as the password and still different: a mismatch at once,
      // without waiting for the field to be left.
      fireEvent.change(confirm, { target: { value: "owner-sesamE" } });
      expect(
        document.getElementById("pdf-security-owner-password-confirm-hint"),
      ).toHaveTextContent(PASSWORDS_DIFFER);
      await waitFor(() => expect(run).toHaveAttribute("aria-disabled", "true"));
      fireEvent.click(run);
      expect(asked).toHaveLength(0);

      fireEvent.change(confirm, { target: { value: "owner-sesame" } });
      await waitFor(() => expect(run).not.toHaveAttribute("aria-disabled"));
      fireEvent.click(run);
      await screen.findByText("Your PDF is protected and ready.", undefined, {
        timeout: 10_000,
      });
      expect(asked[0]!.ownerPassword).toBe("owner-sesame");
    });

    it("the tool page tells the reader about both confirmations", async () => {
      const { default: content } =
        await import("@/lib/tools/content/protect-pdf");
      const steps = content.steps.map((st) => st.body).join(" ");
      expect(steps).toContain(
        "Enter it in the New password field, then type it again in Confirm password. Encrypt PDF stays off until the two match, and a mismatch is pointed out under the second field.",
      );
      expect(steps).toContain(
        "then type an Owner password that differs from the open password, and type it again in Confirm owner password;",
      );
      expect(steps).toContain(
        "Press Encrypt PDF once a file is in place and each password matches its confirmation.",
      );
    });

    it("control: Unlock PDF asks for its password once", async () => {
      answerWithLocalWorker(() => -4);
      render(
        <PdfSecurityWorkerPanel
          tool={tools.find((t) => t.slug === "unlock-pdf")!}
        />,
      );
      expect(
        await screen.findByLabelText("Current password"),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Confirm/)).toBeNull();
    });
  },
);
