import JSZip from "jszip";
import {
  opensFromRight,
  parseCsv,
  previewRows,
  type TablePreview,
} from "./table-extract-preview";

/**
 * The two files of a bank statement's ZIP, opened IN THE BROWSER (2026-12-26),
 * so the page hands over an Excel file and not an archive with one in it. The
 * layout is the engine's (`buildStatementZip`): `tables.xlsx` and `tables.csv`.
 * Loaded with the result; JSZip never rides the page's first load.
 */
export interface StatementFiles {
  xlsx: Uint8Array;
  csv: Uint8Array;
  /** The first rows of the transactions. */
  preview: TablePreview;
}

const XLSX = "tables.xlsx";
const CSV = "tables.csv";

/** Throws when the ZIP is not one: the caller then offers the ZIP itself. */
export async function openStatementZip(
  zip: Uint8Array,
  sheet: string,
): Promise<StatementFiles> {
  const files = await JSZip.loadAsync(zip);
  const [xlsx, csv] = await Promise.all(
    [XLSX, CSV].map((name) => {
      const file = files.file(name);
      if (!file) throw new Error(`no ${name} in the ZIP`);
      return file.async("uint8array");
    }),
  );
  const grid = parseCsv(new TextDecoder().decode(csv));
  return {
    xlsx: xlsx!,
    csv: csv!,
    preview: {
      file: CSV,
      table: null,
      sheet,
      page: null,
      ...previewRows(grid),
      totalRows: grid.length,
      rightToLeft: await opensFromRight(await JSZip.loadAsync(xlsx!), 1),
    },
  };
}
