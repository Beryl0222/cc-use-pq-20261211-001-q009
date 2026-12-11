import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { archived, issue } from "../src/dispatch/archive.js";
import {
  issuePurposeHandover, lookupPublicComponent, projectPublic,
  purposePreview, readPublicVoucher, verifyPurposeHandover,
} from "../src/dispatch/purpose.js";
import { fixture } from "./fixtures.js";
import type { AnomalyCode, PurposePackage } from "../src/dispatch/purpose.js";

function basePackage(handoff: string): PurposePackage {
  return {
    format: "loan-purpose-package/1",
    handoff,
    sources: [
      {
        kind: "authorization", id: "AUTH-STUDY", book: "Slate", object: "Dish",
        purpose: "study", basis: "primary", lender: "North", receiver: "Atrium",
        lenderApproval: { id: "LA-STUDY", minute: 8, state: "approved" },
        receiverReview: null,
        note: "该样本借出前仅限库内学习，不得引用到公开领取表。",
      },
      {
        kind: "condition", id: "COND-DISH", book: "Slate", object: "Dish", note: "",
        checks: [
          { id: "CD-I", stage: "before_loading", curator: "Lin", museum: "North",
            condition: "clear", observed: 13, received: 16, reason: "出库前检查完好" },
          { id: "CD-F", stage: "at_receiving", curator: "Chen", museum: "Atrium",
            condition: "clear", observed: 18, received: 20, reason: "入库复核完好" },
        ],
      },
      {
        kind: "authorization", id: "AUTH-SUPP", book: "Slate", object: "Brick",
        purpose: "exhibit", basis: "supplementary", lender: "North", receiver: "Atrium",
        lenderApproval: { id: "LA-SUPP", minute: 10, state: "approved" },
        receiverReview: { id: "RR-SUPP", minute: 38, state: "pending" },
        note: "补充授权允许展示，但接收馆复核尚缺。",
      },
      {
        kind: "condition", id: "COND-BRICK", book: "Slate", object: "Brick", note: "",
        checks: [
          { id: "CB-I", stage: "before_loading", curator: "Lin", museum: "North",
            condition: "clear", observed: 14, received: 16, reason: "出库前检查完好" },
          { id: "CB-F", stage: "at_receiving", curator: "Chen", museum: "Atrium",
            condition: "review", observed: 19, received: 21, reason: "表面纹理待复核" },
        ],
      },
      {
        kind: "authorization", id: "AUTH-STAMP", book: "Stamp", object: "StampA",
        purpose: "exhibit", basis: "primary", lender: "East", receiver: "Atrium",
        lenderApproval: { id: "LA-STAMP", minute: 20, state: "approved" },
        receiverReview: { id: "RR-STAMP", minute: 30, state: "confirmed" },
        note: "",
      },
      {
        kind: "condition", id: "COND-STAMP", book: "Stamp", object: "StampA", note: "",
        checks: [
          { id: "CS-I", stage: "before_loading", curator: "Aurora", museum: "East",
            condition: "clear", observed: 20, received: 23, reason: "出库前检查完好" },
          { id: "CS-F", stage: "at_receiving", curator: "Sol", museum: "Atrium",
            condition: "clear", observed: 26, received: 28, reason: "入库复核完好" },
        ],
      },
    ],
    bindings: [
      { book: "Slate", object: "Dish", authorization: "AUTH-STUDY", condition: "COND-DISH" },
      { book: "Slate", object: "Brick", authorization: "AUTH-SUPP", condition: "COND-BRICK" },
      { book: "Stamp", object: "StampA", authorization: "AUTH-STAMP", condition: "COND-STAMP" },
    ],
  };
}

function byObject(archive: Awaited<ReturnType<typeof purposePreview>>) {
  return new Map(archive.conclusions.map(row => [row.book + "/" + row.object, row]));
}

test("purpose conclusions route study-only, under-approved and fully approved pieces separately", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  const signed = await issue(f.inputs, 35, report);
  const packageFile = f.path("purposes.json");
  await f.json("purposes.json", basePackage(signed.checksum));

  const archive = await purposePreview(report, packageFile, 40, f.inputs.catalog);
  const rows = byObject(archive);
  assert.equal(rows.get("Slate/Dish")!.disposition, "internal_pickup");
  assert.deepEqual(rows.get("Slate/Dish")!.reasons, ["purpose_study_internal_only"]);
  assert.equal(rows.get("Slate/Dish")!.credential, undefined);

  const brick = rows.get("Slate/Brick")!;
  assert.equal(brick.disposition, "pending_review");
  assert.equal(brick.authorization!.complete, false);
  assert.deepEqual(brick.authorization!.missing, ["receiver_review"]);
  assert.ok(brick.authorization!.reasons.includes("receiver_review_pending"));

  const stamp = rows.get("Stamp/StampA")!;
  assert.equal(stamp.disposition, "public_exhibition");
  assert.match(stamp.credential ?? "", /^PUB-[0-9a-f]{16}$/);
  assert.deepEqual(archive.totals, {
    internal_pickup: 1, public_exhibition: 1, pending_review: 1, pending_condition: 0,
    held_source_dispute: 0, held_physical: 0, no_authorization: 0,
  });
  assert.deepEqual(archive.anomalies, []);

  const voucher = projectPublic(archive);
  assert.deepEqual(voucher.components, [{
    credential: stamp.credential, book: "Stamp", object: "StampA",
    crate: "BoxE", seal: "TieE", display: "Letters", approval: "AUTH-STAMP",
  }]);
  const publicText = JSON.stringify(voucher);
  for (const forbidden of ["Dish", "Brick", "AUTH-STUDY", "AUTH-SUPP", "禁止", "fingerprint",
    "COND-DISH", "COND-BRICK", "receiverReview", "curator"]) {
    assert.equal(publicText.includes(forbidden), false, "public sheet leaks " + forbidden);
  }
  assert.equal(lookupPublicComponent(voucher, "StampA").object, "StampA");
  assert.throws(() => lookupPublicComponent(voucher, "Dish"),
    /not on the public pickup sheet/);

  const publicFile = f.path("public-pickup.json");
  const internalFile = f.path("internal-handover.json");
  const issued = await issuePurposeHandover(
    report, packageFile, 40, f.inputs.catalog, publicFile, internalFile);
  const verified = await verifyPurposeHandover(
    report, packageFile, f.inputs.catalog, publicFile, internalFile);
  assert.deepEqual(verified, {
    verified: true, internal: issued.internalChecksum, public: issued.publicChecksum,
    at: 40, conclusions: 3, anomalies: 0, publicComponents: 1,
  });
  await assert.rejects(() => issuePurposeHandover(
    report, packageFile, 40, f.inputs.catalog, publicFile, internalFile), /EEXIST/);

  // 库内档信封不能被当作公开领取表打开：两种文件的信封契约互不相容。
  await assert.rejects(() => readPublicVoucher(internalFile), /unexpected field archive/);
  const opened = await readPublicVoucher(publicFile);
  assert.equal(opened.voucher.components.length, 1);

  const tampered = JSON.parse(await readFile(publicFile, "utf8"));
  tampered.voucher.components[0].display = "Tampered";
  const badPublic = f.path("public-bad.json");
  await writeFile(badPublic, JSON.stringify(tampered));
  await assert.rejects(() => verifyPurposeHandover(
    report, packageFile, f.inputs.catalog, badPublic, internalFile), /checksum/);

  const internalTampered = JSON.parse(await readFile(internalFile, "utf8"));
  internalTampered.archive.totals.public_exhibition = 9;
  const badInternal = f.path("internal-bad.json");
  await writeFile(badInternal, JSON.stringify(internalTampered));
  await assert.rejects(() => verifyPurposeHandover(
    report, packageFile, f.inputs.catalog, publicFile, badInternal), /checksum/);
});

test("cross-filed authorization and condition sources are discovered for both objects", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  const signed = await issue(f.inputs, 35, report);
  const pkg = basePackage(signed.checksum);
  pkg.bindings = [
    { book: "Slate", object: "Dish", authorization: "AUTH-SUPP", condition: "COND-BRICK" },
    { book: "Slate", object: "Brick", authorization: "AUTH-STUDY", condition: "COND-DISH" },
    { book: "Stamp", object: "StampA", authorization: "AUTH-STAMP", condition: "COND-STAMP" },
  ];
  const packageFile = f.path("swapped.json");
  await f.json("swapped.json", pkg);

  const archive = await purposePreview(report, packageFile, 40, f.inputs.catalog);
  const codes = archive.anomalies.map(row => row.code);
  assert.deepEqual(codes, [
    "authorization_source_swapped", "condition_source_swapped",
    "authorization_source_swapped", "condition_source_swapped",
  ]);
  const rows = byObject(archive);
  for (const key of ["Slate/Dish", "Slate/Brick"]) {
    assert.equal(rows.get(key)!.disposition, "held_source_dispute");
    assert.deepEqual(rows.get(key)!.anomalyCodes.sort(),
      ["authorization_source_swapped", "condition_source_swapped"]);
  }
  assert.equal(rows.get("Stamp/StampA")!.disposition, "public_exhibition");
  assert.equal(projectPublic(archive).components.length, 1);

  const result = await verifyPurposeHandover(
    report, packageFile, f.inputs.catalog,
    ...await issuePair(f, report, packageFile),
  );
  assert.equal(result.verified, true);
  assert.equal(result.anomalies, 4);
});

test("reused, unknown and missing sources are all reported", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  const signed = await issue(f.inputs, 35, report);
  const pkg = basePackage(signed.checksum);
  pkg.bindings = [
    { book: "Slate", object: "Dish", authorization: "AUTH-STUDY", condition: "COND-DISH" },
    { book: "Slate", object: "Brick", authorization: "AUTH-STUDY", condition: "COND-DISH" },
    { book: "Slate", object: "Ghost", authorization: "AUTH-STUDY", condition: "COND-DISH" },
    { book: "Stamp", object: "StampA", authorization: "MISSING-AUTH", condition: "MISSING-COND" },
  ];
  const packageFile = f.path("messy.json");
  await f.json("messy.json", pkg);
  const archive = await purposePreview(report, packageFile, 40, f.inputs.catalog);
  const codes = new Set<AnomalyCode>(archive.anomalies.map(row => row.code));
  const expectedCodes: AnomalyCode[] = ["source_reused", "authorization_source_swapped",
    "condition_source_swapped", "unknown_bound_object", "missing_authorization_source",
    "missing_condition_source"];
  for (const code of expectedCodes) {
    assert.ok(codes.has(code), "expected anomaly " + code + ", got " + JSON.stringify(archive.anomalies));
  }
  const rows = byObject(archive);
  assert.equal(rows.get("Slate/Brick")!.disposition, "held_source_dispute");
  assert.equal(rows.get("Stamp/StampA")!.disposition, "held_source_dispute");
  assert.equal(projectPublic(archive).components.length, 0);
});

test("complete exhibit authorization still waits on a review condition source", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  const signed = await issue(f.inputs, 35, report);

  const review = basePackage(signed.checksum);
  const supp = review.sources.find(row => row.id === "AUTH-SUPP") as Extract<PurposePackage["sources"][number], { kind: "authorization" }>;
  supp.receiverReview = { id: "RR-SUPP-OK", minute: 33, state: "confirmed" };
  await f.json("review.json", review);
  const held = await purposePreview(report, f.path("review.json"), 40, f.inputs.catalog);
  assert.equal(byObject(held).get("Slate/Brick")!.disposition, "pending_condition");
  assert.ok(byObject(held).get("Slate/Brick")!.reasons.includes("condition_review"));
  assert.equal(projectPublic(held).components.length, 1);

  const missingFinal = basePackage(signed.checksum);
  const cond = missingFinal.sources.find(row => row.id === "COND-BRICK") as Extract<PurposePackage["sources"][number], { kind: "condition" }>;
  cond.checks = cond.checks.filter(row => row.stage === "before_loading");
  const supp2 = missingFinal.sources.find(row => row.id === "AUTH-SUPP") as Extract<PurposePackage["sources"][number], { kind: "authorization" }>;
  supp2.receiverReview = { id: "RR-SUPP-OK", minute: 33, state: "confirmed" };
  await f.json("nofinal.json", missingFinal);
  const noFinal = await purposePreview(report, f.path("nofinal.json"), 40, f.inputs.catalog);
  assert.equal(byObject(noFinal).get("Slate/Brick")!.disposition, "pending_condition");
  assert.ok(byObject(noFinal).get("Slate/Brick")!.reasons.includes("condition_missing_final"));

  const noLender = basePackage(signed.checksum);
  const study = noLender.sources.find(row => row.id === "AUTH-STUDY") as Extract<PurposePackage["sources"][number], { kind: "authorization" }>;
  study.lenderApproval = null;
  await f.json("nolender.json", noLender);
  const noLenderArchive = await purposePreview(report, f.path("nolender.json"), 40, f.inputs.catalog);
  assert.equal(byObject(noLenderArchive).get("Slate/Dish")!.disposition, "pending_review");
});

test("package must bind the signed handoff and respect the decision time", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  await issue(f.inputs, 35, report);
  const envelope = await archived(report);
  const wrong = basePackage("0".repeat(64));
  await f.json("wrong.json", wrong);
  await assert.rejects(
    () => purposePreview(report, f.path("wrong.json"), 40, f.inputs.catalog),
    /another handoff/,
  );
  const early = basePackage(envelope.checksum);
  await f.json("early.json", early);
  await assert.rejects(
    () => purposePreview(report, f.path("early.json"), 34, f.inputs.catalog),
    /cutoff precedes the handoff/,
  );
  const malformed = { ...early, unexpected: true };
  await f.json("malformed.json", malformed);
  await assert.rejects(
    () => purposePreview(report, f.path("malformed.json"), 40, f.inputs.catalog),
    /unexpected field unexpected/,
  );
});

test("purpose CLI issues the paired documents and seals the public lookup", async t => {
  const f = await fixture();
  t.after(f.close);
  const report = f.path("handoff.json");
  await issue(f.inputs, 35, report);
  const envelope = await archived(report);
  await f.json("purposes.json", basePackage(envelope.checksum));
  const cli = ["dist/src/cli.js"];
  const common = ["--report", report, "--purposes", f.path("purposes.json"),
    "--catalog", f.inputs.catalog];
  const run = (args: string[]) => spawnSync(process.execPath, [...cli, ...args], { encoding: "utf8" });

  const issued = run(["issue-purpose", ...common, "--at", "40",
    "--public", f.path("public.json"), "--internal", f.path("internal.json")]);
  assert.equal(issued.status, 0, issued.stderr);
  const issuedJson = JSON.parse(issued.stdout);
  assert.equal(issuedJson.archive.totals.public_exhibition, 1);
  assert.equal(issuedJson.publicChecksum.length, 64);

  const verified = run(["verify-purpose", ...common,
    "--public", f.path("public.json"), "--internal", f.path("internal.json")]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).verified, true);

  const lookup = run(["public-lookup", "--public", f.path("public.json"), "--object", "StampA"]);
  assert.equal(lookup.status, 0, lookup.stderr);
  assert.equal(JSON.parse(lookup.stdout).component.display, "Letters");

  const denied = run(["public-lookup", "--public", f.path("public.json"), "--object", "StudySample"]);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /not on the public pickup sheet/);

  const preview = run(["purpose", ...common, "--at", "40"]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).format, "loan-purpose-handover/1");

  const badFlag = run(["purpose", ...common, "--at", "40", "--unknown", "x"]);
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /unrecognized option/);
});

async function issuePair(f: Awaited<ReturnType<typeof fixture>>, report: string, packageFile: string) {
  const publicFile = f.path("pair-public.json");
  const internalFile = f.path("pair-internal.json");
  await issuePurposeHandover(report, packageFile, 40, f.inputs.catalog, publicFile, internalFile);
  return [publicFile, internalFile] as const;
}
