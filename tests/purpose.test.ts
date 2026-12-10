import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { issue } from "../src/dispatch/archive.js";
import { authorizations } from "../src/dispatch/authorizations.js";
import {
  buildHandover, handoverConclusion, issueCredential, issueDossier, prepare,
  projectCredential, verifyCredential, verifyDossier,
  type PurposeFiles, type PublicCredential,
} from "../src/dispatch/handover.js";
import { conditionLog, saveCondition, verifyCondition } from "../src/custody/condition-log.js";
import { hash } from "../src/wire/frame.js";
import { canonical } from "../src/catalog/schema.js";
import { piece, source } from "./fixtures.js";

interface Scenario {
  root: string;
  path: (name: string) => string;
  files: PurposeFiles & { report: string };
  report: string;
  close: () => Promise<void>;
}

async function writeJson(path: string, data: unknown) {
  await writeFile(path, JSON.stringify(data, null, 2) + "\n");
}

/**
 * 对应题面的同一组来件：
 *  - StudySample：授权仅覆盖库内学习（借出前只能库内学习）；
 *  - SupplementVase：补充授权允许展示，但接收馆复核仍为 pending；
 *  - TileA/B/C：一批同类件，用途与接收馆复核均完整批准。
 */
async function scenario(): Promise<Scenario> {
  const root = await mkdtemp(join(tmpdir(), "purpose-test-"));
  const path = (name: string) => join(root, name);

  const study = source("StudyBook", "North", 10, [
    { ...piece("StudySample", "BoxStudy", "TieStudy", 1), mass: 300 },
  ]);
  const supplement = source("SupplementBook", "North", 12, [
    { ...piece("SupplementVase", "BoxSupp", "TieSupp", 1), mass: 400 },
  ]);
  const batch = source("BatchBook", "North", 14, [
    { ...piece("TileA", "BoxTiles", "TieTiles", 1), mass: 200 },
    { ...piece("TileB", "BoxTiles", "TieTiles", 2), mass: 200 },
    { ...piece("TileC", "BoxTiles", "TieTiles", 3), mass: 200 },
  ]);
  await writeFile(path("study.book"), study.file);
  await writeFile(path("supp.book"), supplement.file);
  await writeFile(path("batch.book"), batch.file);
  await writeJson(path("inventory.json"), { streams: [
    { source: "StudyShelf", file: "study.book" },
    { source: "SuppShelf", file: "supp.book" },
    { source: "BatchShelf", file: "batch.book" },
  ] });
  await writeJson(path("catalog.json"), {
    version: 1, edition: "Winter",
    loans: [
      { book: "StudyBook", lender: "North", receiver: "Atrium", from: 0, to: 200, deposit: 10,
        pieces: [{ object: "StudySample", crate: "BoxStudy", mass: 300, tolerance: 20, display: "VaultStudy" }] },
      { book: "SupplementBook", lender: "North", receiver: "Atrium", from: 0, to: 200, deposit: 10,
        pieces: [{ object: "SupplementVase", crate: "BoxSupp", mass: 400, tolerance: 20, display: "SupplementHall" }] },
      { book: "BatchBook", lender: "North", receiver: "Atrium", from: 0, to: 200, deposit: 10,
        pieces: [
          { object: "TileA", crate: "BoxTiles", mass: 200, tolerance: 10, display: "TileGallery" },
          { object: "TileB", crate: "BoxTiles", mass: 200, tolerance: 10, display: "TileGallery" },
          { object: "TileC", crate: "BoxTiles", mass: 200, tolerance: 10, display: "TileGallery" },
        ] },
    ],
    crates: [
      { crate: "BoxStudy", seal: "TieStudy", owner: "North", capacity: 1000 },
      { crate: "BoxSupp", seal: "TieSupp", owner: "North", capacity: 1000 },
      { crate: "BoxTiles", seal: "TieTiles", owner: "North", capacity: 1000 },
    ],
    facilities: [
      { owner: "Atrium", bay: "Main", maximumMass: 5000, windows: [{ from: 0, to: 300 }] },
    ],
  });
  const receipt = (id: string, book: string, crate: string, seal: string, proof: string) =>
    ({ receipt: id, book, crate, museum: "Atrium", seal, proof, minute: 20, state: "confirmed" });
  await writeJson(path("receipts.json"), { receipts: [
    receipt("RevStudyBox", "StudyBook", "BoxStudy", "TieStudy", study.proof),
    receipt("RevSuppBox", "SupplementBook", "BoxSupp", "TieSupp", supplement.proof),
    receipt("RevBatchBox", "BatchBook", "BoxTiles", "TieTiles", batch.proof),
  ] });
  await writeJson(path("plan.json"), { requests: [
    { id: "StudyDelivery", book: "StudyBook", handling: "ordinary", options: [{ bay: "Main", from: 40, to: 50 }] },
    { id: "SuppDelivery", book: "SupplementBook", handling: "ordinary", options: [{ bay: "Main", from: 52, to: 62 }] },
    { id: "BatchDelivery", book: "BatchBook", handling: "reserved", options: [{ bay: "Main", from: 64, to: 74 }] },
  ], unavailable: [] });
  const auth = { format: "loan-authorizations/1", grants: [
    { id: "AuthStudyOnly", book: "StudyBook", object: "StudySample", uses: ["study"], kind: "standard",
      lender: "North", receiver: "Atrium", review: "confirmed", reviewId: "RevStudy01", minute: 18 },
    { id: "AuthVaseSupplement", book: "SupplementBook", object: "SupplementVase", uses: ["display"],
      kind: "supplementary", lender: "North", receiver: "Atrium", review: "pending", minute: 22 },
    { id: "AuthTileA", book: "BatchBook", object: "TileA", uses: ["study", "display"], kind: "standard",
      lender: "North", receiver: "Atrium", review: "confirmed", reviewId: "RevTileA", minute: 19 },
    { id: "AuthTileB", book: "BatchBook", object: "TileB", uses: ["study", "display"], kind: "standard",
      lender: "North", receiver: "Atrium", review: "confirmed", reviewId: "RevTileB", minute: 19 },
    { id: "AuthTileC", book: "BatchBook", object: "TileC", uses: ["study", "display"], kind: "standard",
      lender: "North", receiver: "Atrium", review: "confirmed", reviewId: "RevTileC", minute: 19 },
  ] };
  await writeJson(path("authorizations.json"), auth);

  const inputs = { catalog: path("catalog.json"), receipts: path("receipts.json"),
    inventory: path("inventory.json"), plan: path("plan.json"), width: 128 };
  const report = path("report.json");
  await issue(inputs, 35, report);
  const files: PurposeFiles & { report: string } = {
    report, catalog: path("catalog.json"), authorizations: path("authorizations.json"),
  };
  return { root, path, files, report, close: () => rm(root, { recursive: true, force: true }) };
}

function table(conclusion: Awaited<ReturnType<typeof handoverConclusion>>) {
  const rows: Array<[string, string, string, string, string]> = [];
  for (const book of conclusion.books) {
    for (const object of book.objects) {
      rows.push([book.book, object.object, object.handling,
        object.verdicts.study.state + ":" + object.verdicts.study.reasons.join("|"),
        object.verdicts.display.state + ":" + object.verdicts.display.reasons.join("|")]);
    }
  }
  return rows;
}

test("purpose handover gives a separate on-site conclusion for each physical item and use", async t => {
  const s = await scenario();
  t.after(s.close);
  const conclusion = await handoverConclusion(s.files, 40);
  assert.deepEqual(table(conclusion), [
    ["BatchBook", "TileA", "display_release", "released:", "released:"],
    ["BatchBook", "TileB", "display_release", "released:", "released:"],
    ["BatchBook", "TileC", "display_release", "released:", "released:"],
    ["StudyBook", "StudySample", "internal_release", "released:", "not_authorized:purpose_not_granted"],
    ["SupplementBook", "SupplementVase", "display_pending_review",
      "not_authorized:purpose_not_granted", "pending_review:receiver_review_pending"],
  ]);
  assert.deepEqual(conclusion.summary, {
    objects: 5, displayReleased: 3, studyReleased: 4, displayPendingReview: 1,
    withheld: 0, publicItems: 3, sourceCheckFailures: 0,
  });
  assert.equal(conclusion.sourceChecks.every(check => check.ok), true);
  assert.equal(conclusion.orphanGrants.length, 0);
  assert.deepEqual(conclusion.queues.exhibition.map(entry => entry.object), ["TileA", "TileB", "TileC"]);
  assert.deepEqual(conclusion.queues.internalPickup.map(entry => entry.object),
    ["TileA", "TileB", "TileC", "StudySample"]);
  assert.deepEqual(conclusion.queues.pendingDisplayReview.map(entry => entry.object), ["SupplementVase"]);
  assert.deepEqual(conclusion.queues.withheld, []);
  assert.deepEqual(conclusion.queues.pendingDisplayReview[0].reasons, ["receiver_review_pending"]);
  // 结论分钟不得早于冻结交接报告的截止分钟。
  await assert.rejects(() => handoverConclusion(s.files, 34), /precedes the frozen handoff/);
});

test("public credential is a field-whitelist projection of display-released components only", async t => {
  const s = await scenario();
  t.after(s.close);
  const out = s.path("public.json");
  const envelope = await issueCredential(s.files, 40, "display", out);
  assert.equal(envelope.credential.format, "loan-public-pickup/1");
  assert.deepEqual(envelope.credential.items.map(item => item.object), ["TileA", "TileB", "TileC"]);
  assert.deepEqual(envelope.credential.items.map(item => [item.book, item.crate, item.seal, item.label]), [
    ["BatchBook", "BoxTiles", "TieTiles", "TileGallery"],
    ["BatchBook", "BoxTiles", "TieTiles", "TileGallery"],
    ["BatchBook", "BoxTiles", "TieTiles", "TileGallery"],
  ]);
  assert.equal(envelope.credential.count, 3);
  // 每个公开行只含实物识别字段，内部记录字段不得出现在公开凭据里。
  for (const item of envelope.credential.items) {
    assert.deepEqual(Object.keys(item).sort(), ["book", "crate", "label", "object", "seal"]);
  }
  const raw = await readFile(out, "utf8");
  for (const leaked of ["StudySample", "SupplementVase", "AuthStudyOnly", "note", "span",
    "grantId", "reasons", "observedMass", "evidence", "witness", "condition"]) {
    assert.ok(!raw.includes(leaked), "public credential leaks " + leaked);
  }
  assert.equal((await verifyCredential(s.files, out)).verified, true);

  // 同一机制也能按 study 用途投影库内领取清单（4 件：学习样本 + 三件同类件）。
  const studyConclusion = buildHandover(await prepare(s.files), 40);
  const studyCredential = projectCredential(studyConclusion, "study");
  assert.deepEqual(studyCredential.items.map(item => item.object),
    ["TileA", "TileB", "TileC", "StudySample"]);
});

test("a resealed public form that adds an internal-only component fails replay", async t => {
  const s = await scenario();
  t.after(s.close);
  const out = s.path("public.json");
  await issueCredential(s.files, 40, "display", out);
  const envelope = JSON.parse(await readFile(out, "utf8")) as {
    checksum: string; credential: PublicCredential;
  };
  // 模拟纸面表误引内部记录：把库内学习样本加进公开表，并重新计算信封校验。
  envelope.credential.items.push({ book: "StudyBook", object: "StudySample", crate: "BoxStudy",
    seal: "TieStudy", label: "VaultStudy" });
  envelope.credential.count = 4;
  envelope.checksum = hash(canonical(envelope.credential));
  const tampered = s.path("public-resealed.json");
  await writeFile(tampered, JSON.stringify(envelope));
  await assert.rejects(() => verifyCredential(s.files, tampered), /cannot be reproduced/);
});

test("swapped authorization sources and tampered dossiers are discovered on verification", async t => {
  const s = await scenario();
  t.after(s.close);
  const dossier = s.path("dossier.json");
  const issued = await issueDossier(s.files, 40, dossier);
  assert.equal(issued.dossier.format, "loan-internal-dossier/1");
  const verified = await verifyDossier(s.files, dossier);
  assert.equal(verified.verified, true);
  assert.equal(verified.summary.sourceCheckFailures, 0);

  // 内部调换：把 AuthTileA 与 AuthStudyOnly 两行的 object 指向互换（保留授权号）。
  const auth = JSON.parse(await readFile(s.files.authorizations, "utf8")) as {
    grants: Array<{ id: string; object: string; book: string }>;
  };
  const tile = auth.grants.find(g => g.id === "AuthTileA")!;
  const study = auth.grants.find(g => g.id === "AuthStudyOnly")!;
  const swappedObject = tile.object;
  tile.object = study.object;
  study.object = swappedObject;
  const swappedAuth = s.path("authorizations-swapped.json");
  await writeJson(swappedAuth, auth);
  const swappedFiles = { ...s.files, authorizations: swappedAuth };
  const swappedConclusion = await handoverConclusion(swappedFiles, 40);
  assert.equal(swappedConclusion.summary.sourceCheckFailures, 2);
  assert.ok(swappedConclusion.sourceChecks.some(c => c.code === "grant_unknown_object" && !c.ok));
  await assert.rejects(() => verifyDossier(swappedFiles, dossier), /cannot be reproduced/);
  const publicOut = s.path("public.json");
  await issueCredential(s.files, 40, "display", publicOut);
  await assert.rejects(() => verifyCredential(swappedFiles, publicOut), /cannot be reproduced/);

  // 直接篡改已签发档卷正文而不重算校验：信封校验先失败。
  const raw = JSON.parse(await readFile(dossier, "utf8"));
  raw.dossier.summary.publicItems = 99;
  const tamperedDossier = s.path("dossier-tampered.json");
  await writeFile(tamperedDossier, JSON.stringify(raw));
  await assert.rejects(() => verifyDossier(s.files, tamperedDossier), /checksum does not match/);
});

test("semantic authorization misfilings are recorded as source checks without hiding the finding", async t => {
  const s = await scenario();
  t.after(s.close);
  const auth = JSON.parse(await readFile(s.files.authorizations, "utf8")) as { grants: unknown[] };
  auth.grants.push(
    { id: "GhostGrant", book: "NoSuchBook", object: "Ghost", uses: ["display"], kind: "standard",
      lender: "North", receiver: "Atrium", review: "confirmed", reviewId: "RevGhost" },
    { id: "PartyMismatch", book: "StudyBook", object: "StudySample", uses: ["display"],
      kind: "supplementary", lender: "North", receiver: "OtherMuseum", review: "confirmed",
      reviewId: "RevParty" },
  );
  const badAuth = s.path("authorizations-bad.json");
  await writeJson(badAuth, auth);
  const conclusion = await handoverConclusion({ ...s.files, authorizations: badAuth }, 40);
  const codes = conclusion.sourceChecks.filter(c => !c.ok).map(c => c.code).sort();
  assert.deepEqual(codes, ["grant_party_mismatch", "grant_unknown_book"]);
  assert.deepEqual(conclusion.orphanGrants.map(g => g.id), ["GhostGrant"]);
  const sample = conclusion.books.find(b => b.book === "StudyBook")!.objects[0];
  // 错馆授权不能为 StudySample 打开展示用途；原有 study 完整授权仍有效。
  assert.equal(sample.verdicts.display.state, "not_authorized");
  assert.equal(sample.verdicts.study.state, "released");
  // 带问题的档卷仍可原样签出并复核，sourceChecks 把调换/错挂留给现场处置。
  const out = s.path("dossier-bad.json");
  await issueDossier({ ...s.files, authorizations: badAuth }, 40, out);
  const result = await verifyDossier({ ...s.files, authorizations: badAuth }, out);
  assert.equal(result.verified, true);
  assert.equal(result.summary.sourceCheckFailures, 2);
});

test("authorization registry rejects malformed grants", () => {
  assert.throws(() => authorizations({ format: "loan-authorizations/1", grants: [
    { id: "G1", book: "B1", object: "O1", uses: [], kind: "standard",
      lender: "L", receiver: "R", review: "confirmed", reviewId: "RR" } ] }),
    /no permitted use/);
  assert.throws(() => authorizations({ format: "loan-authorizations/2", grants: [] }),
    /unknown authorization registry format/);
  assert.throws(() => authorizations({ format: "loan-authorizations/1", grants: [
    { id: "G1", book: "B1", object: "O1", uses: ["poster"], kind: "standard",
      lender: "L", receiver: "R", review: "confirmed", reviewId: "RR" } ] }),
    /invalid authorization purpose/);
  assert.throws(() => authorizations({ format: "loan-authorizations/1", grants: [
    { id: "G1", book: "B1", object: "O1", uses: ["display"], kind: "standard",
      lender: "L", receiver: "R", review: "confirmed" } ] }),
    /review receipt/);
  assert.throws(() => authorizations({ format: "loan-authorizations/1", grants: [
    { id: "G1", book: "B1", object: "O1", uses: ["display"], kind: "standard",
      lender: "L", receiver: "R", review: "pending" },
    { id: "G1", book: "B2", object: "O2", uses: ["study"], kind: "standard",
      lender: "L", receiver: "R", review: "confirmed", reviewId: "RR" } ] }),
    /duplicate authorization grant/);
  assert.throws(() => authorizations({ format: "loan-authorizations/1", grants: [
    { id: "G1", book: "B1", object: "O1", uses: ["display"], kind: "standard",
      lender: "L", receiver: "R", review: "confirmed", reviewId: "RR", unexpected: 1 } ] }),
    /unexpected field/);
});

test("condition source bindings enter the dossier and a swapped diary fails replay", async t => {
  const s = await scenario();
  t.after(s.close);
  const reportEnvelope = JSON.parse(await readFile(s.report, "utf8")) as { checksum: string };
  const observations: unknown[] = [];
  const rows: Array<[string, string, number]> = [
    ["StudyBook", "StudySample", 10], ["SupplementBook", "SupplementVase", 12],
    ["BatchBook", "TileA", 14], ["BatchBook", "TileB", 14], ["BatchBook", "TileC", 14],
  ];
  for (const [book, object, received] of rows) {
    observations.push(
      { id: "Before-" + object, book, object, curator: "Aurora", stage: "before_loading",
        condition: "clear", observed: received - 3, received: received - 2, reason: "装载前件况检查" },
      { id: "Final-" + object, book, object, curator: "Sol", stage: "at_receiving",
        condition: "clear", observed: 40, received: 42, reason: "入库现场件况复核" },
    );
  }
  const diary = s.path("diary.json");
  await writeJson(diary, { format: "loan-condition-diary/1", handoff: reportEnvelope.checksum,
    teams: [{ curator: "Aurora", museum: "North" }, { curator: "Sol", museum: "Atrium" }],
    observations });
  const conditionFile = s.path("condition.json");
  const savedCondition = await saveCondition(s.report, diary, 60, conditionFile);
  assert.equal((await verifyCondition(s.report, diary, conditionFile)).verified, true);
  assert.equal(savedCondition.audit.books.flatMap(b => b.objects).every(o => o.state === "ready"), true);

  const filesWithCondition = { ...s.files, condition: conditionFile };
  const dossier = s.path("dossier-condition.json");
  await issueDossier(filesWithCondition, 60, dossier);
  const conclusion = await handoverConclusion(filesWithCondition, 60);
  const tileA = conclusion.books.find(b => b.book === "BatchBook")!.objects.find(o => o.object === "TileA")!;
  assert.deepEqual(tileA.condition, { state: "ready", initial: "Before-TileA", final: "Final-TileA" });
  assert.ok(conclusion.sourceChecks.some(c => c.code === "condition_handoff" && c.ok));
  assert.equal((await verifyDossier(filesWithCondition, dossier, diary)).verified, true);

  // 调换件况来源：把 TileA 的接收现场记录挂到 TileB 上，旧件况档无法用该日记重算。
  const swappedDiary = s.path("diary-swapped.json");
  const swapped = JSON.parse(await readFile(diary, "utf8")) as {
    observations: Array<{ id: string; object: string }>;
  };
  swapped.observations.find(o => o.id === "Final-TileA")!.object = "TileB";
  await writeJson(swappedDiary, swapped);
  await assert.rejects(() => verifyCondition(s.report, swappedDiary, conditionFile), /cannot be replayed/);
  await assert.rejects(() => verifyDossier(filesWithCondition, dossier, swappedDiary), /cannot be replayed/);

  // 直接调用 conditionLog 也能看到调换后 TileA 缺少最终件况。
  const audit = await conditionLog(s.report, swappedDiary, 60);
  const tileAView = audit.books.find(b => b.book === "BatchBook")!.objects.find(o => o.object === "TileA")!;
  assert.equal(tileAView.state, "missing_final");
});

test("CLI handover, issue-credential and verify-dossier work end to end", async t => {
  const s = await scenario();
  t.after(s.close);
  const cli = "dist/src/cli.js";
  const handover = spawnSync(process.execPath,
    [cli, "handover", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--at", "40"], { encoding: "utf8" });
  assert.equal(handover.status, 0, handover.stderr);
  const conclusion = JSON.parse(handover.stdout) as Awaited<ReturnType<typeof handoverConclusion>>;
  assert.equal(conclusion.summary.publicItems, 3);

  const credential = s.path("cli-public.json");
  const issueRun = spawnSync(process.execPath,
    [cli, "issue-credential", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--purpose", "display", "--at", "40",
      "--out", credential], { encoding: "utf8" });
  assert.equal(issueRun.status, 0, issueRun.stderr);
  assert.equal(JSON.parse(issueRun.stdout).credential.count, 3);
  const verify = spawnSync(process.execPath,
    [cli, "verify-credential", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--out", credential], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(JSON.parse(verify.stdout).verified, true);

  const dossier = s.path("cli-dossier.json");
  const dossierRun = spawnSync(process.execPath,
    [cli, "issue-dossier", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--at", "40", "--out", dossier],
    { encoding: "utf8" });
  assert.equal(dossierRun.status, 0, dossierRun.stderr);
  const verifyD = spawnSync(process.execPath,
    [cli, "verify-dossier", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--out", dossier], { encoding: "utf8" });
  assert.equal(verifyD.status, 0, verifyD.stderr);
  assert.equal(JSON.parse(verifyD.stdout).verified, true);

  const badFlag = spawnSync(process.execPath,
    [cli, "handover", "--report", s.report, "--catalog", s.files.catalog,
      "--authorizations", s.files.authorizations, "--at", "40", "--bogus", "x"], { encoding: "utf8" });
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /unrecognized/);
});
