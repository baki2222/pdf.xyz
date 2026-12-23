/**
 * `protectLowPrint`'s start-up proof (audit protect-pdf#4) on a stand-in
 * qpdf: true when the file it returns grants bit 3 and not bit 12, false on
 * an image that refuses the choice, one that prints in full, one that prints
 * nothing, and one with no qpdf. The real qpdf is proven in the worker image.
 */
import { describe, expect, it } from "vitest";
import { createProcessorRegistry } from "../processor";
import { disabledArtifactManifestGate } from "../artifacts/gate";
import { disabledSoundnessGate } from "../soundness/gate";
import type { QpdfProtectInput, QpdfRunner } from "./engine";
import { provesProtectLowPrint } from "./low-print-capability";

const enc = (s: string) => new TextEncoder().encode(s);
const encryptedWithP = (p: number) =>
  enc(
    `%PDF-1.7\n9 0 obj\n<< /Filter /Standard /V 5 /R 6 /P ${p} >>\nendobj\ntrailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n${"0".repeat(64)}\n%%EOF\n`,
  );
const FULL = -4;
const LOW = -4 & ~0x800;
const NONE = -4 & ~0x804;

function prove(
  writeP: (asked: QpdfProtectInput) => number,
  build = createProcessorRegistry,
) {
  let out: Uint8Array | null = null;
  const qpdf: QpdfRunner = {
    isEncrypted: async (b) => b === out,
    requiresPassword: async (b) =>
      b === out ? "needs-password" : "not-encrypted",
    protect: async (_b, opts) => (out = encryptedWithP(writeP(opts))),
    unlock: async () => ({ ok: false, reason: "unreadable" }),
  };
  return provesProtectLowPrint(
    {},
    { qpdf },
    build,
    disabledSoundnessGate(),
    disabledArtifactManifestGate(),
  );
}

describe("provesProtectLowPrint", () => {
  it("passes when the choice reaches qpdf and the file grants bit 3 only", async () => {
    const seen: unknown[] = [];
    expect(
      await prove((asked) => {
        seen.push(asked.permissions?.print);
        return asked.permissions?.print === "low" ? LOW : FULL;
      }),
    ).toBe(true);
    expect(seen).toEqual(["low"]);
  });

  it.each([
    ["prints in full", FULL],
    ["prints nothing", NONE],
  ])("fails when the file %s", async (_name, p) => {
    expect(await prove(() => p)).toBe(false);
  });

  it("fails on an image that refuses the value (an older one)", async () => {
    // The registry with today's option rewritten to one the parser refuses,
    // which is what an older image's parser does with "low".
    const older: typeof createProcessorRegistry = (deps) => {
      const registry = createProcessorRegistry(deps);
      const resolve = registry.resolve.bind(registry);
      registry.resolve = (tool) => {
        const p = resolve(tool);
        return (
          p && {
            ...p,
            process: (input) =>
              p.process({
                ...input,
                options: { ...input.options, permissions: { print: "older" } },
              }),
          }
        );
      };
      return registry;
    };
    expect(await prove(() => LOW, older)).toBe(false);
  });

  it("fails with no qpdf", async () => {
    expect(await provesProtectLowPrint({}, {})).toBe(false);
  });
});
