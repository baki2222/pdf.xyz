// @vitest-environment node
/** The same cases on the plain JavaScript files, as the image starts them. */
import path from "node:path";
import { afterAll } from "vitest";
import { plainChild, removePlainChildren } from "@/tests/isolate/plain";
import { ISOLATED_ENTRY } from "./runner";
import { runnerSuite } from "@/tests/isolate/runner-suite";

const CHILDREN = path.resolve(__dirname, "../../../tests/isolate");

afterAll(removePlainChildren);
runnerSuite(() => ({
  bad: plainChild(path.join(CHILDREN, "bad.child.ts")),
  raw: plainChild(path.join(CHILDREN, "raw-line.child.ts")),
  entry: plainChild(ISOLATED_ENTRY),
}));
