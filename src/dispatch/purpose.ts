import type { Catalog } from "../catalog/loans.js";
import { resolve } from "node:path";
import {
  canonical, fields, id, list, natural, order, sha, unique,
} from "../catalog/schema.js";
import type { Handoff } from "../custody/inspection.js";
import { hash } from "../wire/frame.js";
import { readJson } from "../wire/intake-files.js";
import { catalog as parseCatalog } from "../catalog/loans.js";
import { archived, writeOnce } from "./archive.js";

const digest = (value: unknown) => hash(canonical(value));

/* ------------------------------------------------------------------ */
/* Input contract: loan-purpose-package/1                               */
/* ------------------------------------------------------------------ */

export type PurposeKind = "study" | "exhibit";
export type ApprovalState = "approved" | "confirmed" | "pending" | "rejected";

export interface ApprovalRef {
  id: string;
  minute: number;
  state: ApprovalState;
}

export interface ConditionCheck {
  id: string;
  stage: "before_loading" | "at_receiving";
  curator: string;
  museum: string;
  condition: "clear" | "review";
  observed: number;
  received: number;
  reason: string;
}

export interface AuthorizationSource {
  kind: "authorization";
  id: string;
  book: string;
  object: string;
  purpose: PurposeKind;
  basis: "primary" | "supplementary";
  lender: string;
  receiver: string;
  lenderApproval: ApprovalRef | null;
  receiverReview: ApprovalRef | null;
  note: string;
}

export interface ConditionSource {
  kind: "condition";
  id: string;
  book: string;
  object: string;
  checks: ConditionCheck[];
  note: string;
}

export type PurposeSource = AuthorizationSource | ConditionSource;

export interface PurposeBinding {
  book: string;
  object: string;
  authorization: string;
  condition: string;
}

export interface PurposePackage {
  format: "loan-purpose-package/1";
  handoff: string;
  sources: PurposeSource[];
  bindings: PurposeBinding[];
}

function objectRow(raw: unknown, scope: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(scope + " must be an object");
  }
  return raw as Record<string, unknown>;
}

function noteText(value: unknown, scope: string): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value !== "string" || Buffer.byteLength(value) > 1500 || value.includes("\0")) {
    throw new Error("invalid " + scope + " note");
  }
  return value.normalize("NFC");
}

function approval(raw: unknown, field: string): ApprovalRef | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const row = fields(raw, ["id", "minute", "state"], field);
  if (row.state !== "approved" && row.state !== "confirmed" &&
      row.state !== "pending" && row.state !== "rejected") {
    throw new Error("invalid approval disposition");
  }
  return {
    id: id(row.id, field + " id"),
    minute: natural(row.minute, field + " minute"),
    state: row.state,
  };
}

function conditionCheck(raw: unknown): ConditionCheck {
  const row = fields(raw, ["id", "stage", "curator", "museum", "condition",
    "observed", "received", "reason"], "condition source observation");
  if (row.stage !== "before_loading" && row.stage !== "at_receiving") {
    throw new Error("unknown condition observation stage");
  }
  if (row.condition !== "clear" && row.condition !== "review") {
    throw new Error("unknown condition observation disposition");
  }
  if (typeof row.reason !== "string" || Buffer.byteLength(row.reason) > 1500 ||
      !row.reason.trim()) {
    throw new Error("condition observation requires a description");
  }
  const observed = natural(row.observed, "observation time");
  const received = natural(row.received, "observation receipt");
  if (received < observed) {
    throw new Error("condition observation has future observation time");
  }
  return {
    id: id(row.id, "condition receipt"), stage: row.stage,
    curator: id(row.curator, "curator"), museum: id(row.museum, "museum"),
    condition: row.condition, observed, received, reason: row.reason.normalize("NFC"),
  };
}

function authorizationSource(raw: Record<string, unknown>): AuthorizationSource {
  const row = fields(raw, ["kind", "id", "book", "object", "purpose", "basis",
    "lender", "receiver", "lenderApproval", "receiverReview", "note"], "authorization source");
  if (row.purpose !== "study" && row.purpose !== "exhibit") {
    throw new Error("unknown authorized purpose");
  }
  if (row.basis !== "primary" && row.basis !== "supplementary") {
    throw new Error("unknown authorization basis");
  }
  return {
    kind: "authorization", id: id(row.id, "authorization source"),
    book: id(row.book, "book"), object: id(row.object, "object"),
    purpose: row.purpose, basis: row.basis,
    lender: id(row.lender, "lender"), receiver: id(row.receiver, "receiver"),
    lenderApproval: approval(row.lenderApproval, "lender approval"),
    receiverReview: approval(row.receiverReview, "receiver review"),
    note: noteText(row.note, "authorization"),
  };
}

function conditionSource(raw: Record<string, unknown>): ConditionSource {
  const row = fields(raw, ["kind", "id", "book", "object", "checks", "note"], "condition source");
  const checks = list(row.checks, 20_000, conditionCheck);
  if (checks.length === 0) {
    throw new Error("condition source without observations");
  }
  return {
    kind: "condition", id: id(row.id, "condition source"),
    book: id(row.book, "book"), object: id(row.object, "object"),
    checks, note: noteText(row.note, "condition"),
  };
}

function source(raw: unknown): PurposeSource {
  const row = objectRow(raw, "purpose source");
  if (row.kind === "authorization") {
    return authorizationSource(row);
  }
  if (row.kind === "condition") {
    return conditionSource(row);
  }
  throw new Error("unknown purpose source kind");
}

function binding(raw: unknown): PurposeBinding {
  const row = fields(raw, ["book", "object", "authorization", "condition"], "purpose binding");
  return {
    book: id(row.book, "book"), object: id(row.object, "object"),
    authorization: id(row.authorization, "authorization source"),
    condition: id(row.condition, "condition source"),
  };
}

export function parsePurposePackage(raw: unknown): PurposePackage {
  const row = fields(raw, ["format", "handoff", "sources", "bindings"], "purpose package");
  if (row.format !== "loan-purpose-package/1") {
    throw new Error("unknown purpose package version");
  }
  const sources = list(row.sources, 20_000, source);
  unique(sources, item => item.id, "purpose source");
  const bindings = list(row.bindings, 20_000, binding);
  unique(bindings, item => item.book + "/" + item.object, "purpose binding");
  return {
    format: "loan-purpose-package/1", handoff: sha(row.handoff, "handoff checksum"),
    sources, bindings,
  };
}

/* ------------------------------------------------------------------ */
/* Adjudication output                                                 */
/* ------------------------------------------------------------------ */

export type Disposition =
  | "internal_pickup"        // 仅库内学习授权：走库内领取，不进公开表
  | "public_exhibition"      // 展出授权链完整且件况清楚：独立展出，出公开凭据
  | "pending_review"          // 展出批准不足（如缺接收馆复核）：待核
  | "pending_condition"       // 授权完整但件况待核
  | "held_source_dispute"     // 授权/件况来源调换、错链或矛盾：冻结待查
  | "held_physical"           // 实物或封册核验未通过
  | "no_authorization";       // 同组来件中没有任何用途记录

export type AnomalyCode =
  | "unknown_bound_object"
  | "missing_authorization_source"
  | "missing_condition_source"
  | "authorization_source_swapped"
  | "condition_source_swapped"
  | "source_kind_mismatch"
  | "source_reused"
  | "condition_stage_time"
  | "condition_curator_mismatch"
  | "condition_conflict";

export interface PurposeAnomaly {
  code: AnomalyCode;
  book?: string;
  object?: string;
  source?: string;
  detail?: string;
}

export interface AuthorizationSummary {
  source: string;
  fingerprint: string;
  purpose: PurposeKind;
  basis: "primary" | "supplementary";
  complete: boolean;
  missing: string[];
  reasons: string[];
  lenderApproval: ApprovalRef | null;
  receiverReview: ApprovalRef | null;
}

export interface ConditionSummary {
  source: string;
  fingerprint: string;
  state: "clear" | "review" | "contested" | "missing_final";
  initial?: ConditionCheck;
  final?: ConditionCheck;
}

export interface ObjectConclusion {
  book: string;
  object: string;
  lender: string;
  receiver: string;
  crate: string;
  physicalState: string;
  physicalAccepted: boolean;
  crateConfirmed: boolean;
  received?: number;
  display?: string;
  seal?: string;
  binding?: { authorization: string; condition: string };
  authorization?: AuthorizationSummary;
  condition?: ConditionSummary;
  disposition: Disposition;
  reasons: string[];
  anomalyCodes: AnomalyCode[];
  credential?: string;
}

export interface PurposeArchive {
  format: "loan-purpose-handover/1";
  handoff: string;
  reportCutoff: number;
  at: number;
  edition: string;
  packageDigest: string;
  catalogDigest?: string;
  totals: Record<Disposition, number>;
  conclusions: ObjectConclusion[];
  anomalies: PurposeAnomaly[];
  publicBatch: string;
  publicCount: number;
}

export interface PublicComponent {
  credential: string;
  book: string;
  object: string;
  crate: string;
  seal: string;
  display: string;
  approval: string;
}

export interface PublicVoucher {
  format: "loan-public-pickup/1";
  edition: string;
  at: number;
  batch: string;
  components: PublicComponent[];
}

type ArchivedReport = Awaited<ReturnType<typeof archived>>;

function newestStage(checks: readonly ConditionCheck[], stage: ConditionCheck["stage"]) {
  const rows = checks.filter(item => item.stage === stage)
    .sort((a, b) => b.observed - a.observed || order(a.id, b.id));
  const newest = rows[0];
  const conflict = newest !== undefined && rows.some(item =>
    item.observed === newest.observed && item.condition !== newest.condition);
  return { newest, conflict };
}

function conditionSummary(
  src: ConditionSource, loan: Handoff,
  push: (anomaly: PurposeAnomaly) => void,
): ConditionSummary {
  const fingerprint = digest(src);
  for (const check of src.checks) {
    const expectedMuseum = check.stage === "before_loading" ? loan.lender : loan.receiver;
    if (check.museum !== expectedMuseum) {
      push({ code: "condition_curator_mismatch", book: src.book, object: src.object,
        source: src.id, detail: `${check.curator}@${check.museum} 不应出现在 ${check.stage} 阶段` });
    }
    if (loan.received !== undefined) {
      if (check.stage === "before_loading" && check.observed >= loan.received) {
        push({ code: "condition_stage_time", book: src.book, object: src.object, source: src.id,
          detail: `装载前观察 ${check.observed} 不早于到馆 ${loan.received}` });
      }
      if (check.stage === "at_receiving" && check.observed < loan.received) {
        push({ code: "condition_stage_time", book: src.book, object: src.object, source: src.id,
          detail: `入库观察 ${check.observed} 早于到馆 ${loan.received}` });
      }
    }
  }
  const initial = newestStage(src.checks, "before_loading");
  const final = newestStage(src.checks, "at_receiving");
  if (initial.conflict || final.conflict) {
    push({ code: "condition_conflict", book: src.book, object: src.object, source: src.id,
      detail: "同一分钟存在互斥件况结论" });
    return { source: src.id, fingerprint, state: "contested",
      initial: initial.newest, final: final.newest };
  }
  if (!final.newest) {
    return { source: src.id, fingerprint, state: "missing_final", initial: initial.newest };
  }
  return { source: src.id, fingerprint, state: final.newest.condition,
    initial: initial.newest, final: final.newest };
}

function authorizationSummary(src: AuthorizationSource): AuthorizationSummary {
  const missing: string[] = [];
  const reasons: string[] = [];
  const lender = src.lenderApproval;
  if (!lender) {
    missing.push("lender_approval");
    reasons.push("lender_approval_missing");
  } else if (lender.state !== "approved") {
    missing.push("lender_approval");
    reasons.push("lender_approval_" + lender.state);
  }
  if (src.purpose === "exhibit") {
    const review = src.receiverReview;
    if (!review) {
      missing.push("receiver_review");
      reasons.push("receiver_review_missing");
    } else if (review.state !== "confirmed") {
      missing.push("receiver_review");
      reasons.push("receiver_review_" + review.state);
    }
  }
  return {
    source: src.id, fingerprint: digest(src), purpose: src.purpose, basis: src.basis,
    complete: missing.length === 0, missing, reasons,
    lenderApproval: src.lenderApproval, receiverReview: src.receiverReview,
  };
}

export function adjudicatePurpose(
  report: ArchivedReport, pkg: PurposePackage, at: number, scope?: Catalog,
  catalogDigest?: string,
): PurposeArchive {
  natural(at, "purpose minute");
  if (at < report.report.cutoff) {
    throw new Error("purpose cutoff precedes the handoff decision");
  }
  if (pkg.handoff !== report.checksum) {
    throw new Error("purpose package is bound to another handoff");
  }

  const loans = [...report.report.checked].sort((a, b) => order(a.book, b.book));
  const sources = new Map(pkg.sources.map(item => [item.id, item]));
  const bindings = new Map(pkg.bindings.map(item => [item.book + "/" + item.object, item]));

  const usage = new Map<string, string[]>();
  for (const binding of pkg.bindings) {
    for (const sourceId of [binding.authorization, binding.condition]) {
      const owners = usage.get(sourceId) ?? [];
      owners.push(binding.book + "/" + binding.object);
      usage.set(sourceId, owners);
    }
  }
  const reused = new Set([...usage.entries()].filter(([, owners]) => owners.length > 1)
    .map(([sourceId]) => sourceId));

  const anomalies: PurposeAnomaly[] = [];
  const conclusions: ObjectConclusion[] = [];
  const matched = new Set<string>();

  for (const loan of loans) {
    const policyLoan = scope?.loans.get(loan.book);
    for (const item of [...loan.items].sort((a, b) => order(a.object, b.object))) {
      const key = loan.book + "/" + item.object;
      matched.add(key);
      const binding = bindings.get(key);
      const crateFinding = loan.crates.find(row => row.crate === item.crate);
      const policy = policyLoan?.pieces.find(row => row.object === item.object);
      const cratePolicy = scope?.crates.get(item.crate);
      const base: ObjectConclusion = {
        book: loan.book, object: item.object, lender: loan.lender, receiver: loan.receiver,
        crate: item.crate, physicalState: item.state, physicalAccepted: item.state === "accepted",
        crateConfirmed: crateFinding?.inspection.state === "confirmed", received: loan.received,
        display: policy?.display, seal: cratePolicy?.seal,
        disposition: "no_authorization", reasons: [], anomalyCodes: [],
      };
      if (!binding) {
        conclusions.push({ ...base, reasons: ["no_purpose_binding"] });
        continue;
      }

      const local: PurposeAnomaly[] = [];
      const push = (anomaly: PurposeAnomaly) => {
        local.push(anomaly);
        anomalies.push(anomaly);
      };
      const reasons: string[] = [];
      let authorization: AuthorizationSummary | undefined;
      let condition: ConditionSummary | undefined;

      const authRaw = sources.get(binding.authorization);
      if (!authRaw) {
        push({ code: "missing_authorization_source", book: loan.book, object: item.object,
          source: binding.authorization });
      } else if (authRaw.kind !== "authorization") {
        push({ code: "source_kind_mismatch", book: loan.book, object: item.object,
          source: binding.authorization, detail: "授权位引用了件况来源" });
      } else {
        if (authRaw.book !== loan.book || authRaw.object !== item.object) {
          push({ code: "authorization_source_swapped", book: loan.book, object: item.object,
            source: authRaw.id,
            detail: `来源实际指向 ${authRaw.book}/${authRaw.object}` });
        }
        if (reused.has(authRaw.id)) {
          push({ code: "source_reused", book: loan.book, object: item.object, source: authRaw.id,
            detail: "同一授权来源被多个实物绑定" });
        }
        authorization = authorizationSummary(authRaw);
        reasons.push(...authorization.reasons);
      }

      const condRaw = sources.get(binding.condition);
      if (!condRaw) {
        push({ code: "missing_condition_source", book: loan.book, object: item.object,
          source: binding.condition });
      } else if (condRaw.kind !== "condition") {
        push({ code: "source_kind_mismatch", book: loan.book, object: item.object,
          source: binding.condition, detail: "件况位引用了授权来源" });
      } else {
        if (condRaw.book !== loan.book || condRaw.object !== item.object) {
          push({ code: "condition_source_swapped", book: loan.book, object: item.object,
            source: condRaw.id,
            detail: `来源实际指向 ${condRaw.book}/${condRaw.object}` });
        }
        if (reused.has(condRaw.id)) {
          push({ code: "source_reused", book: loan.book, object: item.object, source: condRaw.id,
            detail: "同一件况来源被多个实物绑定" });
        }
        condition = conditionSummary(condRaw, loan, push);
      }

      const physicalOk = loan.state === "ready" && base.physicalAccepted && base.crateConfirmed;
      let disposition: Disposition;
      if (local.length > 0) {
        disposition = "held_source_dispute";
      } else if (!physicalOk) {
        disposition = "held_physical";
        if (loan.state !== "ready") {
          reasons.push("book_" + loan.state);
        }
        if (!base.physicalAccepted) {
          reasons.push("object_" + item.state);
        }
        if (!base.crateConfirmed) {
          reasons.push("crate_receipt_" + (crateFinding?.inspection.state ?? "missing"));
        }
      } else if (authorization && !authorization.complete) {
        disposition = "pending_review";
      } else if (authorization?.purpose === "study") {
        disposition = "internal_pickup";
        reasons.push("purpose_study_internal_only");
      } else if (authorization?.purpose === "exhibit") {
        if (!condition || condition.state !== "clear" || !condition.final) {
          disposition = "pending_condition";
          reasons.push("condition_" + (condition?.state ?? "missing"));
        } else {
          disposition = "public_exhibition";
        }
      } else {
        disposition = "no_authorization";
        reasons.push("authorization_unresolved");
      }

      const conclusion: ObjectConclusion = {
        ...base,
        binding: { authorization: binding.authorization, condition: binding.condition },
        authorization, condition, disposition, reasons,
        anomalyCodes: [...new Set(local.map(row => row.code))],
      };
      if (disposition === "public_exhibition" && authorization) {
        conclusion.credential = "PUB-" + hash(canonical({
          handoff: report.checksum, book: loan.book, object: item.object,
          authorization: authorization.source, fingerprint: authorization.fingerprint,
        })).slice(0, 16);
      }
      conclusions.push(conclusion);
    }
  }

  for (const binding of pkg.bindings) {
    const key = binding.book + "/" + binding.object;
    if (!matched.has(key)) {
      anomalies.push({ code: "unknown_bound_object", book: binding.book, object: binding.object,
        source: binding.authorization, detail: "绑定目标不在本次签署来件组内" });
    }
  }

  conclusions.sort((a, b) => order(a.book, b.book) || order(a.object, b.object));
  anomalies.sort((a, b) =>
    order(a.book ?? "", b.book ?? "") || order(a.object ?? "", b.object ?? "") ||
    order(a.code, b.code) || order(a.source ?? "", b.source ?? ""));

  const totals = {
    internal_pickup: 0, public_exhibition: 0, pending_review: 0, pending_condition: 0,
    held_source_dispute: 0, held_physical: 0, no_authorization: 0,
  } as Record<Disposition, number>;
  for (const row of conclusions) {
    totals[row.disposition] += 1;
  }
  const publicCount = totals.public_exhibition;
  const publicBatch = "BATCH-" + hash(canonical(
    conclusions.filter(row => row.disposition === "public_exhibition")
      .map(row => [row.credential, row.book, row.object]),
  )).slice(0, 16);

  return {
    format: "loan-purpose-handover/1",
    handoff: report.checksum, reportCutoff: report.report.cutoff, at,
    edition: report.report.edition, packageDigest: digest(pkg), catalogDigest,
    totals, conclusions, anomalies, publicBatch, publicCount,
  };
}

/* ------------------------------------------------------------------ */
/* Public projection: allow-listed, never references internal records  */
/* ------------------------------------------------------------------ */

export function projectPublic(archive: PurposeArchive): PublicVoucher {
  const components: PublicComponent[] = archive.conclusions
    .filter(row => row.disposition === "public_exhibition")
    .map(row => {
      if (!row.credential || !row.display || !row.seal || !row.authorization) {
        throw new Error("public projection requires catalog enrichment");
      }
      return {
        credential: row.credential, book: row.book, object: row.object, crate: row.crate,
        seal: row.seal, display: row.display, approval: row.authorization.source,
      };
    })
    .sort((a, b) => order(a.book, b.book) || order(a.object, b.object));
  return {
    format: "loan-public-pickup/1", edition: archive.edition, at: archive.at,
    batch: archive.publicBatch, components,
  };
}

export function parsePublicVoucher(raw: unknown): PublicVoucher {
  const row = fields(raw, ["format", "edition", "at", "batch", "components"], "public pickup voucher");
  if (row.format !== "loan-public-pickup/1") {
    throw new Error("unknown public pickup voucher version");
  }
  const components = list(row.components, 20_000, value => {
    const item = fields(value, ["credential", "book", "object", "crate", "seal",
      "display", "approval"], "public component");
    return {
      credential: id(item.credential, "credential"), book: id(item.book, "book"),
      object: id(item.object, "object"), crate: id(item.crate, "crate"),
      seal: id(item.seal, "seal"), display: id(item.display, "display"),
      approval: id(item.approval, "approval"),
    } satisfies PublicComponent;
  });
  unique(components, item => item.credential, "public credential");
  unique(components, item => item.object, "public component");
  return {
    format: "loan-public-pickup/1", edition: id(row.edition, "edition"),
    at: natural(row.at, "voucher minute"), batch: id(row.batch, "public batch"),
    components: components.sort((a, b) => order(a.book, b.book) || order(a.object, b.object)),
  };
}

export function lookupPublicComponent(voucher: PublicVoucher, key: string): PublicComponent {
  const component = voucher.components.find(item => item.object === key || item.credential === key);
  if (!component) {
    throw new Error("component is not on the public pickup sheet: " + key);
  }
  return component;
}

/* ------------------------------------------------------------------ */
/* File-facing issue / verify / read                                   */
/* ------------------------------------------------------------------ */

async function loadContext(reportFile: string, packageFile: string, catalogFile: string) {
  const [report, packageRaw, catalogRaw] = await Promise.all([
    archived(reportFile), readJson(packageFile), readJson(catalogFile),
  ]);
  const pkg = parsePurposePackage(packageRaw);
  const scope = parseCatalog(catalogRaw);
  const catalogFingerprint = digest(catalogRaw);
  if (catalogFingerprint !== report.report.inputs.catalog) {
    throw new Error("purpose catalog does not match the signed handoff catalog");
  }
  return { report, pkg, scope, catalogFingerprint };
}

export async function purposePreview(
  reportFile: string, packageFile: string, at: number, catalogFile: string,
): Promise<PurposeArchive> {
  const { report, pkg, scope, catalogFingerprint } = await loadContext(reportFile, packageFile, catalogFile);
  return adjudicatePurpose(report, pkg, at, scope, catalogFingerprint);
}

export interface PurposeIssueResult {
  internalFile: string;
  internalChecksum: string;
  publicFile: string;
  publicChecksum: string;
  archive: PurposeArchive;
  voucher: PublicVoucher;
}

export async function issuePurposeHandover(
  reportFile: string, packageFile: string, at: number, catalogFile: string,
  publicFile: string, internalFile: string,
): Promise<PurposeIssueResult> {
  if (resolve(publicFile) === resolve(internalFile)) {
    throw new Error("public and internal outputs must be different files");
  }
  const { report, pkg, scope, catalogFingerprint } = await loadContext(reportFile, packageFile, catalogFile);
  const archive = adjudicatePurpose(report, pkg, at, scope, catalogFingerprint);
  const voucher = projectPublic(archive);
  const internalChecksum = digest(archive);
  const publicChecksum = digest(voucher);
  await writeOnce(internalFile, { checksum: internalChecksum, archive });
  await writeOnce(publicFile, { checksum: publicChecksum, voucher });
  return { internalFile, internalChecksum, publicFile, publicChecksum, archive, voucher };
}

export async function readPublicVoucher(file: string): Promise<{
  checksum: string; voucher: PublicVoucher;
}> {
  const envelope = fields(await readJson(file), ["checksum", "voucher"], "public voucher envelope");
  const checksum = sha(envelope.checksum, "public voucher checksum");
  const voucher = parsePublicVoucher(envelope.voucher);
  if (digest(voucher) !== checksum) {
    throw new Error("public voucher payload or checksum does not match");
  }
  return { checksum, voucher };
}

async function readPurposeArchiveFile(file: string): Promise<{
  checksum: string; archive: PurposeArchive;
}> {
  const envelope = fields(await readJson(file), ["checksum", "archive"], "internal purpose envelope");
  const checksum = sha(envelope.checksum, "purpose archive checksum");
  const archive = envelope.archive as PurposeArchive;
  const shape = fields(archive, ["format", "handoff", "reportCutoff", "at", "edition",
    "packageDigest", "catalogDigest", "totals", "conclusions", "anomalies",
    "publicBatch", "publicCount"], "purpose archive");
  if (shape.format !== "loan-purpose-handover/1") {
    throw new Error("unknown purpose archive version");
  }
  if (digest(archive) !== checksum) {
    throw new Error("purpose archive payload or checksum does not match");
  }
  return { checksum, archive };
}

export async function verifyPurposeHandover(
  reportFile: string, packageFile: string, catalogFile: string,
  publicFile: string, internalFile: string,
) {
  const [internalEnvelope, publicEnvelope, context] = await Promise.all([
    readPurposeArchiveFile(internalFile),
    readPublicVoucher(publicFile),
    loadContext(reportFile, packageFile, catalogFile),
  ]);
  const replay = adjudicatePurpose(
    context.report, context.pkg, internalEnvelope.archive.at, context.scope,
    context.catalogFingerprint,
  );
  if (digest(replay) !== internalEnvelope.checksum) {
    throw new Error("purpose handover cannot be replayed from the supplied inputs");
  }
  const replayVoucher = projectPublic(replay);
  if (digest(replayVoucher) !== publicEnvelope.checksum) {
    throw new Error("public pickup voucher cannot be reproduced from the purpose handover");
  }
  return {
    verified: true as const,
    internal: internalEnvelope.checksum,
    public: publicEnvelope.checksum,
    at: internalEnvelope.archive.at,
    conclusions: internalEnvelope.archive.conclusions.length,
    anomalies: internalEnvelope.archive.anomalies.length,
    publicComponents: publicEnvelope.voucher.components.length,
  };
}
