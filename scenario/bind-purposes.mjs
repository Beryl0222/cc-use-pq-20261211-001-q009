// 读取已签署来件报告信封的 checksum，把用途包绑定到同一组来件，生成 purposes.json。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
const dataDir = join(here, "data");

const handoffEnvelope = JSON.parse(await readFile(join(outDir, "handoff.json"), "utf8"));
if (typeof handoffEnvelope.checksum !== "string" || !/^[a-f0-9]{64}$/.test(handoffEnvelope.checksum)) {
  throw new Error("handoff envelope is missing a checksum");
}
const base = JSON.parse(await readFile(join(dataDir, "purposes.base.json"), "utf8"));
base.handoff = handoffEnvelope.checksum;
await writeFile(join(dataDir, "purposes.json"), JSON.stringify(base, null, 2) + "\n");
console.log(JSON.stringify({ handoff: handoffEnvelope.checksum, purposes: join(dataDir, "purposes.json") }));
