/**
 * Test entry: a child that lies to the parent. It speaks the protocol by
 * hand, and what it says is chosen by the bytes of its job.
 */
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { inputFile, OUTPUT_FILE } from "@/lib/workers/isolate/protocol";

const channel = new net.Socket({ fd: 3, readable: true, writable: true });
const say = (line: string) => channel.write(`${line}\n`);
say('{"v":1,"type":"ready"}');
channel.once("data", (job) => {
  const { dir } = JSON.parse(job.toString()) as { dir: string };
  writeFileSync(path.join(dir, OUTPUT_FILE), new Uint8Array(100));
  const what = readFileSync(path.join(dir, inputFile(0)), "utf8");
  if (what === "negative")
    say('{"v":1,"type":"result","value":1,"outputBytes":-4}');
  if (what === "wrong-size")
    say('{"v":1,"type":"result","value":1,"outputBytes":50}');
  if (what === "right-size")
    say('{"v":1,"type":"result","value":1,"outputBytes":100}');
  if (what === "not-json") say("hello");
  if (what === "other-version") say('{"v":2,"type":"result","value":1}');
  // Then it stays: only the parent ends it.
  setInterval(() => {}, 1000);
});
