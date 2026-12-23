// @vitest-environment node
/** The same cases on the plain JavaScript files, as the image starts them. */
import path from "node:path";
import { plainChild } from "@/tests/isolate/plain";
import { ISOLATED_ENTRY } from "./runner";
import { runnerSuite } from "@/tests/isolate/runner-suite";

const CHILDREN = path.resolve(__dirname, "../../../tests/isolate");

runnerSuite(() => ({
  bad: plainChild(path.join(CHILDREN, "bad.child.ts")),
  raw: plainChild(path.join(CHILDREN, "raw-line.child.ts")),
  entry: plainChild(ISOLATED_ENTRY),
}));
