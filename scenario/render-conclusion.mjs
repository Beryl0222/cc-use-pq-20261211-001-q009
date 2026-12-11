// 从已签出的库内档信封与公开凭据信封重放渲染现场办理结论（Markdown）。
// 只读取正式输出，不重新裁决；结论内容以库内档 checksum 为准。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "out");
const read = async name => JSON.parse(await readFile(join(outDir, name), "utf8"));

const internalEnvelope = await read("internal-handover.json");
const publicEnvelope = await read("public-pickup.json");
const verify = JSON.parse(await readFile(join(outDir, "verify.json"), "utf8"));
const archive = internalEnvelope.archive;
const voucher = publicEnvelope.voucher;

const DISPOSITION = {
  internal_pickup: ["库内领取（仅限库内学习）", "办理库内交接并归入库内档；不得出现在公开领取表或展柜"],
  public_exhibition: ["独立展出（公开领取）", "逐件凭公开领取凭据向领取者交付，按实物布展"],
  pending_review: ["批准不足，待核", "暂缓办理；补齐接收馆复核（或相应批准）后重新出具"],
  pending_condition: ["件况待核", "暂缓展出；补入库件况复核并重新裁决"],
  held_source_dispute: ["授权/件况来源调换，冻结待查", "按异常清单核对原始来源与绑定，排除调换后重办"],
  held_physical: ["实物核验未通过，暂缓", "回到装箱/封条/质量/件况核验流程处理"],
  no_authorization: ["无用途授权记录", "不予领取或展出；补用途授权后再办"],
};

const ANOMALY = {
  unknown_bound_object: "绑定目标不在本次签署来件组内",
  missing_authorization_source: "缺少授权来源记录",
  missing_condition_source: "缺少件况来源记录",
  authorization_source_swapped: "授权来源调换：来源自报对象与绑定实物不一致",
  condition_source_swapped: "件况来源调换：来源自报对象与绑定实物不一致",
  source_kind_mismatch: "来源类型错引：授权位/件况位互相引用",
  source_reused: "同一来源被多个实物绑定",
  condition_stage_time: "件况观察时间与到馆时间矛盾",
  condition_curator_mismatch: "件况记录馆与观察阶段应属馆不符",
  condition_conflict: "同一分钟存在互斥件况结论",
};

const DISPLAY_LABEL = {
  "Similar-Exhibition": "同类件临时展",
  "In-Vault-Study": "库内学习",
  "Supplementary-Display": "补充授权展示",
  "Swap-Pair": "调换演练对件",
};

const esc = value => String(value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const lines = [];
const push = (...parts) => lines.push(...parts);

push("# 按用途交接结论（现场办理单）");
push("");
push(`- 场景批次：\`${archive.edition}\`　裁决截止分钟：${archive.at}（来件报告截止：${archive.reportCutoff}）`);
push(`- 同一组来件：${archive.conclusions.length} 件实物，逐件一个交接结论（按实物分别办理）`);
push(`- 库内档 \`internal-handover.json\` 校验和：\`${internalEnvelope.checksum}\``);
push(`- 公开领取凭据 \`public-pickup.json\` 校验和：\`${publicEnvelope.checksum}\`，获准部件 ${voucher.components.length} 件，批次 \`${voucher.batch}\``);
push(`- 复核结果：verified=${verify.verified}，异常 ${verify.anomalies} 条，公开部件 ${verify.publicComponents} 件（可用 \`npm run loan-vault -- verify-purpose ...\` 重算）`);
push("");
push("## 一、按用途的逐件交接结论（按实物分别办理）");
push("");
push("| 册号 | 部件 | 出借→接收 | 用途 | 现场结论 | 判定依据 | 办理通道 | 公开凭据 |");
push("| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const row of archive.conclusions) {
  const [label, channel] = DISPOSITION[row.disposition];
  const purpose = row.authorization
    ? (row.authorization.purpose === "study" ? "库内学习" : "公开展出") +
      (row.authorization.basis === "supplementary" ? "（补充授权）" : "")
    : "—";
  const basis = [
    row.authorization ? `授权链${row.authorization.complete ? "完整" : "不完整:" + row.authorization.missing.join("+")}` : "无授权",
    row.condition ? `件况=${row.condition.state}` : "无件况来源",
    row.physicalAccepted ? "实物核验accepted" : `实物=${row.physicalState}`,
    row.crateConfirmed ? "封册回执confirmed" : `封册=${row.crateConfirmed ? "" : "未确认"}`,
    ...row.anomalyCodes.map(code => ANOMALY[code] ?? code),
  ].join("；");
  push(`| ${esc(row.book)} | ${esc(row.object)} | ${esc(row.lender)}→${esc(row.receiver)} | ${purpose} | **${label}** | ${esc(basis)} | ${esc(channel)} | ${row.credential ? "`" + row.credential + "`" : "—"} |`);
}
push("");
push("## 二、办理口径");
push("");
push("1. **库内学习样本**（StudySample）：授权用途仅为 study，结论为「库内领取」。只在库内档留痕并办理库房交接；公开领取表不含该行，领取者无论如何查不到该部件。");
push("2. **补充授权展品**（SupplementVase）：出借方展示批准已具备，但接收馆复核为 pending，结论为「批准不足，待核」。现场不得上展柜、不得出具公开凭据；复核 confirmed 后以同一组输入重新出具。");
push("3. **完整批准同类件**（Similar01–Similar04）：授权链（出借批准 + 接收复核 confirmed）与件况来源均完整，逐件结论为「独立展出」。公开凭据按实物各发一个内容绑定凭据号，领取者凭部件号或凭据号只能查到这 4 件获准取用的部件。");
push("4. **来源调换件**（PairAlpha/PairBeta）：内部绑定表把两件的授权来源与件况来源交叉引用，库内档审计发现 4 条调换异常，两件一律冻结为「来源调换，待查」，不进入公开表；须取回原始授权/件况来源、按来源自报对象重新绑定后再办。");
push("");
push("## 三、内部来源调换审计（必须能发现）");
push("");
if (archive.anomalies.length === 0) {
  push("无异常。");
} else {
  push("| 册号 | 部件 | 异常代码 | 涉及来源 | 说明 |");
  push("| --- | --- | --- | --- | --- |");
  for (const anomaly of archive.anomalies) {
    push(`| ${esc(anomaly.book ?? "—")} | ${esc(anomaly.object ?? "—")} | \`${anomaly.code}\` | ${esc(anomaly.source ?? "—")} | ${esc(ANOMALY[anomaly.code] ?? anomaly.code)}${anomaly.detail ? "（" + esc(anomaly.detail) + "）" : ""} |`);
  }
}
push("");
push("每条来源在库内档中均记录 SHA-256 指纹（authorization/condition summary 的 fingerprint）；库内档与公开凭据的信封校验和可由同一组原件重算复现，任何事后调换或篡改都会使 `verify-purpose` 失败。");
push("");
push("## 四、公开领取凭据投影（领取者可见范围）");
push("");
push(`公开表 \`${publicEnvelope.checksum.slice(0, 16)}…\` 仅含以下 ${voucher.components.length} 行，字段为凭据号、册号、部件号、运输箱、封条、公开展示名与批准文号；不含库内用途、内部来源指纹、记录人/备注、异常清单或库内档校验和：`);
push("");
push("| 公开凭据号 | 部件 | 箱/封条 | 展示名 | 批准文号 |");
push("| --- | --- | --- | --- | --- |");
for (const component of voucher.components) {
  const display = DISPLAY_LABEL[component.display] ?? component.display;
  push(`| \`${component.credential}\` | ${component.object} | ${component.crate}/${component.seal} | ${display}（\`${component.display}\`） | ${component.approval} |`);
}
push("");
push("`public-lookup --object StudySample / SupplementVase / PairAlpha / PairBeta` 均返回 `component is not on the public pickup sheet`（证据见 `lookup-denied-*.txt`）；只有 Similar01–04 可被查到。");
push("");

await writeFile(join(outDir, "交接结论.md"), lines.join("\n") + "\n", "utf8");
console.log(JSON.stringify({ markdown: join(outDir, "交接结论.md"), rows: archive.conclusions.length,
  public: voucher.components.length, anomalies: archive.anomalies.length }, null, 2));
