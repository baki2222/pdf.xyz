// @vitest-environment node
/** The runner's cases on children started through tsx, as in development. */
import path from "node:path";
import { ISOLATED_ENTRY } from "./runner";
import { runnerSuite } from "@/tests/isolate/runner-suite";

const CHILDREN = path.resolve(__dirname, "../../../tests/isolate");

runnerSuite(() => ({
  bad: path.join(CHILDREN, "bad.child.ts"),
  raw: path.join(CHILDREN, "raw-line.child.ts"),
  entry: ISOLATED_ENTRY,
}));
