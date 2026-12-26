"use client";

import { useEffect, useState } from "react";
import { STATEMENT_SHEET_NAME } from "@/lib/jobs/extract-tables-options";
import { downloadBytes } from "@/lib/pdf/browser";
import {
  openStatementZip,
  type StatementFiles,
} from "@/lib/workers/statement-files";
import type { TableExtractWorkerResult } from "@/lib/workers/table-extract-client";
import { outputFile } from "@/lib/intent/run-output";
import { DownloadCta, ResultCard } from "./runner/runner-kit";
import { statementLines, statementReadySentence } from "./statement-lines";
import { tableFindingLines } from "./table-extract-findings";
import { PreviewTable } from "./table-extract-preview";
import { workerOutput } from "./worker-panel-shell";

const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

type Done = Extract<TableExtractWorkerResult, { ok: true }>;

/** `statement-tables.zip` → `statement`. */
const stemOf = (name: string) => name.replace(/(?:-tables)?\.zip$/i, "");

/**
 * Bank Statement to Excel's result: the workbook and the CSV as files of
 * their own, what the check of the balances said, and the first rows. Its own
 * chunk, fetched when a result arrives. A ZIP that cannot be opened here is
 * offered as it is.
 */
export default function StatementResult({
  outcome,
  inputBytes,
}: {
  outcome: Done;
  inputBytes?: number;
}) {
  const zip = outcome.output;
  const [read, setRead] = useState<{
    zip: Uint8Array;
    files: StatementFiles | null;
  } | null>(null);
  useEffect(() => {
    let live = true;
    openStatementZip(zip, STATEMENT_SHEET_NAME).then(
      (files) => live && setRead({ zip, files }),
      () => live && setRead({ zip, files: null }),
    );
    return () => {
      live = false;
    };
  }, [zip]);
  if (read?.zip !== zip) return null;

  const { files } = read;
  const stem = stemOf(outcome.artifact.filename);
  const tables = outcome.job?.results?.tables;
  const ready = statementReadySentence(tables?.statement);
  // Its first line counts tables, which this card does not speak of; the
  // second names the pages that gave none.
  const pages = tableFindingLines(
    tables,
    outcome.job?.results?.ocr !== undefined,
  ).slice(1);
  return (
    <ResultCard
      announce={ready}
      output={
        files
          ? outputFile(files.xlsx, `${stem}.xlsx`, XLSX_TYPE)
          : workerOutput(zip, outcome.artifact)
      }
      inputBytes={inputBytes}
    >
      <p className="text-ok text-sm">{ready}</p>
      <div className="text-muted flex flex-col gap-1 text-sm leading-relaxed">
        {[...statementLines(tables), ...pages].map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      {files ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <DownloadCta
              onClick={() =>
                downloadBytes(files.xlsx, `${stem}.xlsx`, XLSX_TYPE)
              }
            >
              Download {stem}.xlsx
            </DownloadCta>
            <DownloadCta
              onClick={() =>
                downloadBytes(files.csv, `${stem}.csv`, "text/csv")
              }
            >
              Download {stem}.csv
            </DownloadCta>
          </div>
          <PreviewTable table={files.preview} />
        </>
      ) : (
        <DownloadCta
          onClick={() => downloadBytes(zip, outcome.artifact.filename)}
        >
          Download {outcome.artifact.filename}
        </DownloadCta>
      )}
    </ResultCard>
  );
}
