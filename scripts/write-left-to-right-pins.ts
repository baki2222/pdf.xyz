/** Writes `src/tests/left-to-right-pins.json`: see `left-to-right-pins.ts`. */
import { writeFileSync } from "node:fs";
import { leftToRightDigests } from "@/tests/left-to-right-pins";

async function main() {
  const pins = await leftToRightDigests();
  writeFileSync(
    "src/tests/left-to-right-pins.json",
    `${JSON.stringify(pins, null, 2)}\n`,
  );
  console.log(`${Object.keys(pins).length} recordings pinned`);
}

void main();
