// @vitest-environment node
/**
 * Audit wave 2, text-to-pdf#5: which files Text to PDF opens.
 *
 * Until this test the gate was `type === "text/plain" || /\.(txt|text)$/`, so
 * a .log, the use case the page itself names, was turned away whenever
 * Windows gave it no type, and so were .csv, .md, .json and source files that
 * are nothing but text. The gate now has two halves, both held here:
 *
 *  - BY NAME: a file whose name or type names a catalogue format is opened
 *    only when that format is one Text to PDF's `accept` row lists — derived,
 *    both directions, over every format the tables know, so the catalogue and
 *    the gate cannot drift apart. A name no table knows (.log, .json, .py) is
 *    decided by its bytes.
 *  - BY BYTES: a PNG, a PDF or a ZIP renamed .log is refused, whatever its
 *    name; text in UTF-8, UTF-16 or Windows-1252 is not.
 */
import { describe, expect, it } from "vitest";
import { tools } from "@/lib/tools/catalog";
import {
  FORMATS,
  UNSUPPORTED_FORMATS,
  toolAcceptsFormat,
} from "@/lib/intent/formats";
import { EXTENSIONS_BY_FORMAT } from "@/lib/jobs/mime-by-format";
import {
  OTHER_TEXT_EXTENSIONS,
  TEXT_PICKER_ACCEPT,
  isLikelyTextFile,
  looksBinary,
  plainTextVerdict,
  textNameVerdict,
} from "./plain-text-gate";

const enc = (s: string) => new TextEncoder().encode(s);
const textToPdf = tools.find((t) => t.slug === "text-to-pdf")!;

const PNG_HEAD = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01,
]);

describe("by name: the catalogue's accept row IS the gate, for every known format", () => {
  const known = [...FORMATS, ...UNSUPPORTED_FORMATS];

  it("health: the corpus is every format the tables know, at a plausible size", () => {
    expect(known.length).toBeGreaterThanOrEqual(25);
    expect(known.length).toBeLessThan(60);
    // Positive control: the corpus holds formats on both sides.
    expect(known).toContain("TXT");
    expect(known).toContain("PNG");
  });

  it("a file of format F opens exactly when Text to PDF's accept row lists F", () => {
    const wrong: string[] = [];
    for (const format of known) {
      const exts = EXTENSIONS_BY_FORMAT[format] ?? [];
      const accepted = toolAcceptsFormat(textToPdf.accept, format);
      for (const ext of exts) {
        const opens =
          textNameVerdict({ name: `f.${ext}`, type: "" }) === "text";
        if (opens !== accepted)
          wrong.push(`.${ext} (${format}): gate ${opens}, accept ${accepted}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("accept names TXT, Markdown and CSV — the text formats the tables know", () => {
    for (const f of ["TXT", "MD", "CSV"])
      expect(toolAcceptsFormat(textToPdf.accept, f as never), f).toBe(true);
    expect(toolAcceptsFormat(textToPdf.accept, "HTML")).toBe(false);
  });

  it("names no table knows are text by extension: .log, .json and source files", () => {
    for (const name of [
      "server.log",
      "data.json",
      "app.py",
      "main.ts",
      "a.yaml",
      "b.ini",
    ])
      expect(textNameVerdict({ name, type: "" }), name).toBe("text");
    // …and none of them is a format some table already owns.
    for (const ext of OTHER_TEXT_EXTENSIONS)
      for (const [format, exts] of Object.entries(EXTENSIONS_BY_FORMAT))
        expect(exts, `${ext} is ${format}'s`).not.toContain(ext);
  });

  it("a nameless, typeless file is left to its bytes, and a PDF or an image never opens", () => {
    expect(textNameVerdict({ name: "Makefile", type: "" })).toBe("unknown");
    expect(isLikelyTextFile({ name: "Makefile", type: "" })).toBe(true);
    expect(isLikelyTextFile({ name: "a.pdf", type: "" })).toBe(false);
    expect(isLikelyTextFile({ name: "photo.png", type: "image/png" })).toBe(
      false,
    );
    expect(isLikelyTextFile({ name: "notes.log", type: "" })).toBe(true);
    expect(isLikelyTextFile({ name: "x", type: "text/plain" })).toBe(true);
    // An extension no table and no list knows is some other kind of file,
    // even full of text: the sweeps' "a file nothing takes" is such a .xyz.
    expect(textNameVerdict({ name: "notes.xyz", type: "" })).toBe("other");
    expect(
      textNameVerdict({ name: "notes.xyz", type: "application/octet-stream" }),
    ).toBe("other");
  });

  it("the picker offers every text extension the gate opens by name", () => {
    const offered = TEXT_PICKER_ACCEPT.split(",").filter((t) =>
      t.startsWith("."),
    );
    const byName = [
      ...["TXT", "MD", "MARKDOWN", "CSV"].flatMap(
        (f) => EXTENSIONS_BY_FORMAT[f]!,
      ),
      ...OTHER_TEXT_EXTENSIONS,
    ].map((e) => `.${e}`);
    expect([...offered].sort()).toEqual([...byName].sort());
    for (const ext of offered)
      expect(textNameVerdict({ name: `f${ext}`, type: "" }), ext).toBe("text");
  });
});

describe("by bytes: binary data is refused, text in any encoding we read is not", () => {
  it("text is not binary: ASCII, UTF-8, Windows-1252, UTF-16 with and without a mark, ANSI colours", () => {
    expect(looksBinary(enc("2026-11-29 12:00 GET /index 200\n"))).toBe(false);
    expect(looksBinary(enc("café “quoted” — ঢাকা\n"))).toBe(false);
    expect(
      looksBinary(
        Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x71, 0x94]),
      ),
    ).toBe(false);
    const le = Uint8Array.from([0xff, 0xfe, 0x68, 0, 0x69, 0]);
    expect(looksBinary(le)).toBe(false);
    const leNoBom = new Uint8Array(
      [..."hello world"].flatMap((c) => [c.charCodeAt(0), 0]),
    );
    expect(looksBinary(leNoBom)).toBe(false);
    const esc = String.fromCharCode(27);
    expect(looksBinary(enc(`${esc}[31mred${esc}[0m ok\n`))).toBe(false);
  });

  it("binary is binary: a PNG, a PDF, a ZIP, and bytes full of NULs", () => {
    expect(looksBinary(PNG_HEAD)).toBe(true);
    expect(looksBinary(enc("%PDF-1.7\n%âãÏÓ\n"))).toBe(true);
    expect(
      looksBinary(Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0])),
    ).toBe(true);
    expect(
      looksBinary(Uint8Array.from([0x61, 0x00, 0x62, 0x63, 0x00, 0x00, 0x01])),
    ).toBe(true);
  });

  it("review of lane w4: a WAV whose samples look like UTF-16 is still binary; text starting RIFF is not", () => {
    // 7 of Windows' own .wav files passed as text: the UTF-16 exemption ran
    // BEFORE the signature check, and RIFF was not a signature at all.
    const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
    const riff = (form: string) =>
      Uint8Array.from([
        ...ascii("RIFF"),
        0x24,
        0x08,
        0x00,
        0x00,
        ...ascii(form),
        ...ascii("fmt "),
        // Quiet 16-bit samples: one ASCII byte and a NUL, over and over.
        ...Array.from({ length: 400 }, (_, i) => [0x41 + (i % 26), 0]).flat(),
      ]);
    // Health: these samples alone read as UTF-16 text.
    expect(looksBinary(riff("WAVE").subarray(16))).toBe(false);
    for (const form of ["WAVE", "AVI ", "WEBP"])
      expect(looksBinary(riff(form)), form).toBe(true);
    // A TrueType head (Windows' own fonts passed too, in the fix's probe of
    // 810 files under C:/Windows): version 1.0, then table records.
    const ttf = Uint8Array.from([
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
      0x0f,
      ...Array.from({ length: 200 }, (_, i) => [0, 0x61 + (i % 26)]).flat(),
    ]);
    expect(looksBinary(ttf.subarray(4))).toBe(false); // health
    expect(looksBinary(ttf)).toBe(true);
    expect(
      looksBinary(enc("RIFF is the container format of WAV files.\n")),
    ).toBe(false);
  });

  it("the verdict: a PNG renamed .log is refused for its bytes, a real .log opens, a PDF for its name", async () => {
    const fake = new File([PNG_HEAD], "server.log", { type: "" });
    expect(await plainTextVerdict(fake)).toEqual({ ok: false, why: "binary" });
    const real = new File(["GET / 200\n"], "server.log", { type: "" });
    expect(await plainTextVerdict(real)).toEqual({ ok: true });
    const pdf = new File([enc("%PDF-1.7\n")], "a.pdf", {
      type: "application/pdf",
    });
    expect(await plainTextVerdict(pdf)).toEqual({ ok: false, why: "not-text" });
  });
});
