/**
 * Writes `src/tests/left-to-right-pins.json` and
 * `src/tests/left-to-right-table-pins.json`: see the modules beside them.
 */
import { writeFileSync } from "node:fs";
import { leftToRightDigests } from "@/tests/left-to-right-pins";
import { leftToRightTableDigests } from "@/tests/left-to-right-table-pins";

async function main() {
  for (const [file, pins] of [
    ["left-to-right-pins", await leftToRightDigests()],
    ["left-to-right-table-pins", await leftToRightTableDigests()],
  ] as const) {
    writeFileSync(
      `src/tests/${file}.json`,
      `${JSON.stringify(pins, null, 2)}\n`,
    );
    console.log(`${file}: ${Object.keys(pins).length} pinned`);
  }
}

void main();
