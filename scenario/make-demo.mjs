// 生成“按用途交接”演示场景的全部离线输入。
// 只使用 Node 内置模块；帧格式与 src/wire/frame.ts、src/wire/book.ts 保持一致：
// 十进制 UTF-8 字节数 + ':' + 原始 JSON 载荷 + 换行；摘要为各载荷 SHA-256 后按换行连接再 SHA-256。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "data");
mkdirSync(dataDir, { recursive: true });

const sha256 = value => createHash("sha256").update(value).digest("hex");
const writeJson = (name, value) =>
  writeFileSync(join(dataDir, name), JSON.stringify(value, null, 2) + "\n");

function encodeFrame(payload) {
  const json = JSON.stringify(payload);
  return Buffer.from(String(Buffer.byteLength(json, "utf8")) + ":" + json + "\n", "utf8");
}

function bookProof(digests) {
  return sha256(digests.join("\n"));
}

function buildBook({ book, lender, received }, pieces) {
  const frames = [encodeFrame({ type: "open", book, lender, received })];
  const digests = [];
  pieces.forEach((piece, index) => {
    const payload = { type: "piece", number: index + 1, ...piece };
    frames.push(encodeFrame(payload));
    digests.push(sha256(JSON.stringify(payload)));
  });
  const proof = bookProof(digests);
  frames.push(encodeFrame({ type: "close", count: pieces.length, contents: proof }));
  return { file: Buffer.concat(frames), proof };
}

const clearChecks = (prefix, book, object, lenderMuseum, receiverMuseum, arrived, finalAt) => [
  { id: prefix + "-I", stage: "before_loading", curator: "Lin", museum: lenderMuseum,
    condition: "clear", observed: arrived - 2, received: arrived, reason: "装载前目检完好，封条完整。" },
  { id: prefix + "-F", stage: "at_receiving", curator: "Chen", museum: receiverMuseum,
    condition: "clear", observed: finalAt, received: finalAt + 2, reason: "接收馆入库复核件况清楚。" },
];

// ---- 来件组：四种册、八件实物 -------------------------------------
const seriesObjects = ["Similar01", "Similar02", "Similar03", "Similar04"];
const spec = [
  {
    book: "StudyBook", lender: "NorthVault", receiver: "Atrium", received: 10,
    file: "study.book", slot: { from: 30, to: 42 },
    crates: [{ crate: "CaseStudy", seal: "SealStudy", owner: "NorthVault", capacity: 2000 }],
    pieces: [{
      object: "StudySample", crate: "CaseStudy", seal: "SealStudy", mass: 500,
      condition: "clear", note: "一件样本：正式借出前只批准库内学习，不得公开展出。",
    }],
  },
  {
    book: "SupplementBook", lender: "North", receiver: "Atrium", received: 12,
    file: "supplement.book", slot: { from: 44, to: 56 },
    crates: [{ crate: "CaseSupp", seal: "SealSupp", owner: "North", capacity: 2000 }],
    pieces: [{
      object: "SupplementVase", crate: "CaseSupp", seal: "SealSupp", mass: 620,
      condition: "clear", note: "另一份补充授权：出借方允许展示，接收馆复核尚未完成。",
    }],
  },
  {
    book: "SeriesBook", lender: "North", receiver: "Atrium", received: 14,
    file: "series.book", slot: { from: 58, to: 70 },
    crates: [{ crate: "CaseSeries", seal: "SealSeries", owner: "North", capacity: 2000 }],
    pieces: seriesObjects.map((object, i) => ({
      object, crate: "CaseSeries", seal: "SealSeries", mass: 480, condition: "clear",
      note: `临时借展同类件第 ${i + 1}/4 件，授权与接收复核均已完整批准。`,
    })),
  },
  {
    book: "SwapBook", lender: "North", receiver: "Atrium", received: 16,
    file: "swap.book", slot: { from: 72, to: 84 },
    crates: [{ crate: "CasePair", seal: "SealPair", owner: "North", capacity: 2000 }],
    pieces: [
      { object: "PairAlpha", crate: "CasePair", seal: "SealPair", mass: 300,
        condition: "clear", note: "内部来源调换演练：授权与件况来源应被交叉发现。" },
      { object: "PairBeta", crate: "CasePair", seal: "SealPair", mass: 310,
        condition: "clear", note: "内部来源调换演练：授权与件况来源应被交叉发现。" },
    ],
  },
];

const inventoryStreams = [];
const receipts = [];
const catalogLoans = [];
const catalogCrates = [];
const planRequests = [];
const packageSources = [];
const bindings = [];

for (const loan of spec) {
  const built = buildBook(loan, loan.pieces);
  writeFileSync(join(dataDir, loan.file), built.file);
  inventoryStreams.push({ source: loan.book + "Shelf", file: loan.file });
  for (const crate of loan.crates) {
    catalogCrates.push(crate);
    receipts.push({
      receipt: "Rec-" + loan.book, book: loan.book, crate: crate.crate,
      museum: loan.receiver, seal: crate.seal, proof: built.proof, minute: 20,
      state: "confirmed",
    });
  }
  catalogLoans.push({
    book: loan.book, lender: loan.lender, receiver: loan.receiver,
    from: 5, to: 200, deposit: 8,
    pieces: loan.pieces.map(piece => ({
      object: piece.object, crate: piece.crate, mass: piece.mass, tolerance: 15,
      display: loan.book === "SeriesBook" ? "Similar-Exhibition"
        : loan.book === "StudyBook" ? "In-Vault-Study"
        : loan.book === "SupplementBook" ? "Supplementary-Display" : "Swap-Pair",
    })),
  });
  planRequests.push({
    id: "Req-" + loan.book, book: loan.book, handling: "ordinary",
    options: [{ bay: "Main", ...loan.slot }],
  });
}

writeJson("catalog.json", {
  version: 1,
  edition: "PurposeDay-009",
  loans: catalogLoans,
  crates: catalogCrates,
  facilities: [
    { owner: "Atrium", bay: "Main", maximumMass: 5000, windows: [{ from: 0, to: 500 }] },
    { owner: "Atrium", bay: "Small", maximumMass: 1000, windows: [{ from: 0, to: 500 }] },
  ],
});
writeJson("inventory.json", { streams: inventoryStreams });
writeJson("receipts.json", { receipts });
writeJson("plan.json", { requests: planRequests, unavailable: [] });

// ---- 用途包：授权来源 + 件况来源 + 内部绑定表 -----------------------
// 情形一：库内学习样本（用途 study，授权完整但永不公开）
packageSources.push(
  {
    kind: "authorization", id: "AUTH-STUDY-01", book: "StudyBook", object: "StudySample",
    purpose: "study", basis: "primary", lender: "NorthVault", receiver: "Atrium",
    lenderApproval: { id: "LA-STUDY-01", minute: 8, state: "approved" },
    receiverReview: null,
    note: "正式借出前仅批准库内学习；只能进入库内领取通道。",
  },
  {
    kind: "condition", id: "COND-STUDY-01", book: "StudyBook", object: "StudySample", note: "",
    checks: clearChecks("COND-STUDY-01", "StudyBook", "StudySample", "NorthVault", "Atrium", 10, 18),
  },
);
bindings.push({ book: "StudyBook", object: "StudySample",
  authorization: "AUTH-STUDY-01", condition: "COND-STUDY-01" });

// 情形二：补充授权允许展示，但接收馆复核停在 pending（待核）
packageSources.push(
  {
    kind: "authorization", id: "AUTH-SUPP-02", book: "SupplementBook", object: "SupplementVase",
    purpose: "exhibit", basis: "supplementary", lender: "North", receiver: "Atrium",
    lenderApproval: { id: "LA-SUPP-02", minute: 11, state: "approved" },
    receiverReview: { id: "RR-SUPP-02", minute: 26, state: "pending" },
    note: "补充授权已由出借方批准展示；接收馆复核尚未确认，结论应为待核。",
  },
  {
    kind: "condition", id: "COND-SUPP-02", book: "SupplementBook", object: "SupplementVase", note: "",
    checks: clearChecks("COND-SUPP-02", "SupplementBook", "SupplementVase", "North", "Atrium", 12, 20),
  },
);
bindings.push({ book: "SupplementBook", object: "SupplementVase",
  authorization: "AUTH-SUPP-02", condition: "COND-SUPP-02" });

// 情形三：临时借展一批同类件，逐件拥有完整批准（出借批准 + 接收复核 confirmed）
seriesObjects.forEach((object, i) => {
  const n = String(i + 1).padStart(2, "0");
  packageSources.push(
    {
      kind: "authorization", id: `AUTH-SERIES-${n}`, book: "SeriesBook", object,
      purpose: "exhibit", basis: "primary", lender: "North", receiver: "Atrium",
      lenderApproval: { id: `LA-SERIES-${n}`, minute: 13, state: "approved" },
      receiverReview: { id: `RR-SERIES-${n}`, minute: 24, state: "confirmed" },
      note: `同类件 ${n} 的完整批准链，按实物独立办理。`,
    },
    {
      kind: "condition", id: `COND-SERIES-${n}`, book: "SeriesBook", object, note: "",
      checks: clearChecks(`COND-SERIES-${n}`, "SeriesBook", object, "North", "Atrium", 14, 22),
    },
  );
  bindings.push({ book: "SeriesBook", object,
    authorization: `AUTH-SERIES-${n}`, condition: `COND-SERIES-${n}` });
});

// 情形四（审计演练）：PairAlpha/PairBeta 的来源文件本身各自正确，
// 但内部绑定表把两件的授权与件况来源整体对调——必须在库内档审计中被发现。
packageSources.push(
  {
    kind: "authorization", id: "AUTH-PAIR-A", book: "SwapBook", object: "PairAlpha",
    purpose: "exhibit", basis: "primary", lender: "North", receiver: "Atrium",
    lenderApproval: { id: "LA-PAIR-A", minute: 15, state: "approved" },
    receiverReview: { id: "RR-PAIR-A", minute: 25, state: "confirmed" }, note: "",
  },
  {
    kind: "authorization", id: "AUTH-PAIR-B", book: "SwapBook", object: "PairBeta",
    purpose: "exhibit", basis: "primary", lender: "North", receiver: "Atrium",
    lenderApproval: { id: "LA-PAIR-B", minute: 15, state: "approved" },
    receiverReview: { id: "RR-PAIR-B", minute: 25, state: "confirmed" }, note: "",
  },
  {
    kind: "condition", id: "COND-PAIR-A", book: "SwapBook", object: "PairAlpha", note: "",
    checks: clearChecks("COND-PAIR-A", "SwapBook", "PairAlpha", "North", "Atrium", 16, 24),
  },
  {
    kind: "condition", id: "COND-PAIR-B", book: "SwapBook", object: "PairBeta", note: "",
    checks: clearChecks("COND-PAIR-B", "SwapBook", "PairBeta", "North", "Atrium", 16, 24),
  },
);
bindings.push(
  { book: "SwapBook", object: "PairAlpha", authorization: "AUTH-PAIR-B", condition: "COND-PAIR-B" },
  { book: "SwapBook", object: "PairBeta", authorization: "AUTH-PAIR-A", condition: "COND-PAIR-A" },
);

// handoff 校验和在签署报告后由 bind-purposes.mjs 注入。
writeJson("purposes.base.json", {
  format: "loan-purpose-package/1",
  handoff: null,
  sources: packageSources,
  bindings,
});

console.log(JSON.stringify({
  dataDir, books: spec.map(loan => loan.file),
  objects: catalogLoans.map(loan => [loan.book, loan.pieces.map(piece => piece.object)]),
  sources: packageSources.length, bindings: bindings.length,
}, null, 2));
