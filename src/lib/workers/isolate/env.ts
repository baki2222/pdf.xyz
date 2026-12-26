/**
 * The environment of the process that reads a visitor's PDF: an ALLOWLIST.
 *
 * The daemon's own environment holds the storage, queue, AI and sealing
 * credentials. The child parses the least trusted bytes we have and needs
 * none of them, so a name is passed to it only by being written here. A
 * credential added to the worker tomorrow is left out without anyone
 * remembering to.
 *
 * WHAT THIS DOES NOT STOP. The child runs as the same user as the daemon, so
 * code running in it could read the daemon's environment from `/proc`. The
 * list keeps a credential out of the parser's reach by accident (a log, a
 * crash, a helper's own settings); it is not a wall against a parser that was
 * taken over. That needs a second user in the image.
 *
 * Left out on purpose:
 *  - `PDFXYZ_PDF_TEXT_TMPDIR` and `PDFXYZ_PDF_STRUCTURE_TMPDIR`: they would
 *    put pdftotext's and qpdf's temp files outside the attempt's folder,
 *    which is what the parent removes after a kill. The parent reads the
 *    first as the folder's own parent instead (`./runner`).
 *  - `NODE_OPTIONS`: the child's flags are the runner's.
 */
type Env = Record<string, string | undefined>;

/** This process's own: always taken from it, whatever settings it is given. */
const HOST_NAMES = [
  // The last five are Windows' names.
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TZ",
  "NODE_ENV",
  "TMPDIR",
  "FONTCONFIG_PATH",
  "TEMP",
  "TMP",
  "SystemRoot",
  "PATHEXT",
  "USERPROFILE",
] as const;

const SETTING_NAMES = [
  // pdftotext's settings (`../pdf-text/native-config`).
  "PDFXYZ_PDF_TEXT",
  "PDFXYZ_NATIVE_PDF_TEXT",
  "PDFXYZ_PDF_TEXT_BIN",
  "PDFXYZ_PDF_TEXT_TIMEOUT_MS",
  "PDFXYZ_PDF_TEXT_MAX_INPUT_BYTES",
  "PDFXYZ_PDF_TEXT_MAX_OUTPUT_BYTES",
  // qpdf's, for the rebuild of a damaged file (`../pdf-structure`).
  "PDFXYZ_PDF_STRUCTURE",
  "PDFXYZ_NATIVE_PDF_STRUCTURE",
  "PDFXYZ_PDF_STRUCTURE_QPDF_BIN",
  "PDFXYZ_QPDF_BIN",
  "PDFXYZ_PDF_STRUCTURE_TIMEOUT_MS",
  "PDFXYZ_PDF_STRUCTURE_MAX_INPUT_BYTES",
  "PDFXYZ_PDF_STRUCTURE_MAX_OUTPUT_BYTES",
  // mutool's, for PDF to SVG (`../pdf-to-svg/native-config`).
  "PDFXYZ_PDF_TO_SVG",
  "PDFXYZ_PDF_TO_SVG_MUTOOL_BIN",
  "PDFXYZ_PDF_TO_SVG_MAX_INPUT_BYTES",
  // Ghostscript's, for the same tool's print colours.
  "PDFXYZ_GHOSTSCRIPT_BIN",
] as const;

export const CHILD_ENV_NAMES = [...HOST_NAMES, ...SETTING_NAMES] as const;

/** What Windows' process start adds to any child, asked for or not. */
const ADDED_BY_WINDOWS = [
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "SYSTEMDRIVE",
  "USERDOMAIN",
  "USERNAME",
  "WINDIR",
];

/** May a child report this name? Asked of a real child, never of our own list. */
export function mayBeInChild(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    CHILD_ENV_NAMES.some((allowed) => allowed.toUpperCase() === upper) ||
    (process.platform === "win32" && ADDED_BY_WINDOWS.includes(upper))
  );
}

/** The child's environment: the names above that are set, and no other. */
export function childEnvironment(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [names, from] of [
    [HOST_NAMES, process.env],
    [SETTING_NAMES, env],
  ] as const)
    for (const name of names) {
      const value = from[name];
      if (value !== undefined) out[name] = value;
    }
  return out;
}
