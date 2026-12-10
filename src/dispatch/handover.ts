import { archived, writeOnce } from "./archive.js";
import { catalog, type Catalog } from "../catalog/loans.js";
import { canonical, fields, natural, order, sha } from "../catalog/schema.js";
import type { Decision } from "../custody/receipts.js";
import { verifyCondition } from "../custody/condition-log.js";
import { hash } from "../wire/frame.js";
import { readJson } from "../wire/intake-files.js";
import {
  authorizations, authorizationDigest, grantDigest, PURPOSES,
  type Grant, type Purpose,
} from "./authorizations.js";

type HandoffReport = Awaited<ReturnType<typeof archived>>["report"];
type HandoffRecord = HandoffReport["checked"][number];
type ObjectRecord = HandoffRecord["items"][number];

export const PURPOSE_HANDOVER_FORMAT = "loan-purpose-handover/1";
export const PUBLIC_CREDENTIAL_FORMAT = "loan-public-pickup/1";
export const INTERNAL_DOSSIER_FORMAT = "loan-internal-dossier/1";

export type VerdictState = "released" | "pending_review" | "not_authorized" | "held";
export type Handling = "display_release" | "internal_release" | "display_pending_review" | "withheld";

export interface PurposeVerdict {
  purpose: Purpose;
  state: VerdictState;
  /** 获准后现场办理通道：vault=库内领取，exhibition=公开领取凭据送展。 */
  channel: "vault" | "exhibition" | null;
  reasons: string[];
  grantIds: string[];
}

export interface GrantBinding {
  id: string;
  uses: Purpose[];
  kind: Grant["kind"];
  review: Grant["review"];
  reviewId?: string;
  minute?: number;
  digest: string;
  partyOk: boolean;
}

export interface ConditionBinding {
  state: string;
  initial?: string;
  final?: string;
}

export interface ObjectHandover {
  book: string;
  object: string;
  crate: string;
  seal: string;
  label: string;
  physicalState: ObjectRecord["state"];
  observedMass?: number;
  evidence?: ObjectRecord["span"];
  crateInspection: Decision;
  condition: ConditionBinding | null;
  grants: GrantBinding[];
  verdicts: Record<Purpose, PurposeVerdict>;
  handling: Handling;
}

export interface BookHandover {
  book: string;
  lender: string;
  receiver: string;
  reportState: HandoffRecord["state"];
  received?: number;
  proof?: string;
  objects: ObjectHandover[];
}

export type SourceCheckCode =
  | "authorization_binding"
  | "grant_unknown_book"
  | "grant_unknown_object"
  | "grant_party_mismatch"
  | "condition_binding"
  | "condition_unknown_object"
  | "condition_handoff";

export interface SourceCheck {
  code: SourceCheckCode;
  ok: boolean;
  book?: string;
  object?: string;
  grantId?: string;
  detail: string;
}

export interface HandoverSummary {
  objects: number;
  displayReleased: number;
  studyReleased: number;
  displayPendingReview: number;
  withheld: number;
  publicItems: number;
  sourceCheckFailures: number;
}

/** 现场办理的四条处置车道：内部领取、独立展出、展出待核、扣留。 */
export interface QueueEntry {
  book: string;
  object: string;
  crate: string;
  seal: string;
  label: string;
  grantIds: string[];
  reasons: string[];
}

export interface HandoverQueues {
  internalPickup: QueueEntry[];
  exhibition: QueueEntry[];
  pendingDisplayReview: QueueEntry[];
  withheld: QueueEntry[];
}

export interface HandoverConclusion {
  format: typeof PURPOSE_HANDOVER_FORMAT;
  edition: string;
  concludedAt: number;
  handoff: string;
  authorizationDigest: string;
  catalogDigest: string;
  conditionChecksum: string | null;
  books: BookHandover[];
  queues: HandoverQueues;
  orphanGrants: Grant[];
  sourceChecks: SourceCheck[];
  summary: HandoverSummary;
}

export interface PublicPickupItem {
  book: string;
  object: string;
  crate: string;
  seal: string;
  label: string;
}

/** 公开领取凭据：字段白名单投影，只含已获准该用途的实物身份信息。 */
export interface PublicCredential {
  format: typeof PUBLIC_CREDENTIAL_FORMAT;
  purpose: Purpose;
  receiver: string;
  concludedAt: number;
  handoff: string;
  authorizationDigest: string;
  edition: string;
  items: PublicPickupItem[];
  count: number;
}

export interface ConditionAudit {
  format: "loan-condition-audit/1";
  handoff: string;
  cutoff: number;
  input: string;
  books: Array<{
    book: string;
    objects: Array<ConditionBinding & { object: string }>;
  }>;
}

export interface HandoverSources {
  report: HandoffReport;
  handoffChecksum: string;
  catalogScope: Catalog;
  catalogDigest: string;
  authorizationRaw: unknown;
  condition?: ConditionAudit | null;
}

export interface PurposeFiles {
  report: string;
  catalog: string;
  authorizations: string;
  condition?: string;
}

function verdict(purpose: Purpose, state: VerdictState, reasons: string[], grantIds: string[]): PurposeVerdict {
  return {
    purpose, state, reasons, grantIds: [...grantIds].sort(order),
    channel: state === "released" ? (purpose === "display" ? "exhibition" : "vault") : null,
  };
}

function conditionIndex(audit: ConditionAudit) {
  const index = new Map<string, ConditionBinding & { object: string }>();
  for (const book of audit.books) {
    for (const row of book.objects) {
      index.set(book.book + "/" + row.object, row);
    }
  }
  return index;
}

/**
 * 按用途逐件得出交接结论。判定顺序：实物/箱封/件况等保管门槛 →
 * 该用途授权是否完整批准 → 补充授权待接收馆复核 → 根本未授予该用途。
 * 所有授权与件况来源的绑定都进入 sourceChecks，调换或错挂会留下可复核记录。
 */
export function buildHandover(sources: HandoverSources, concludedAt: number): HandoverConclusion {
  natural(concludedAt, "conclusion minute");
  const { report, handoffChecksum, catalogScope, catalogDigest, authorizationRaw } = sources;
  if (concludedAt < report.cutoff) {
    throw new Error("purpose handover precedes the frozen handoff decision");
  }
  if (report.inputs.catalog !== catalogDigest) {
    throw new Error("catalog does not match the catalog bound to the frozen handoff");
  }
  const condition = sources.condition ?? null;
  if (condition && condition.handoff !== handoffChecksum) {
    throw new Error("condition audit is bound to another handoff");
  }

  const grants = authorizations(authorizationRaw);
  const authDigest = authorizationDigest(authorizationRaw);
  const records = new Map(report.checked.map(row => [row.book, row]));
  const checks: SourceCheck[] = [];
  const orphanGrants: Grant[] = [];

  // 授权来源与冻结交接报告的交叉锚定：授权号必须落在确切册/件与出借接收方上。
  const validGrants = new Map<string, Grant[]>();
  for (const grant of grants) {
    const key = grant.book + "/" + grant.object;
    const book = records.get(grant.book);
    const item = book?.items.find(row => row.object === grant.object);
    if (!book) {
      checks.push({ code: "grant_unknown_book", ok: false, book: grant.book, grantId: grant.id,
        detail: "grant references a book absent from the frozen handoff" });
      orphanGrants.push(grant);
      continue;
    }
    if (!item) {
      checks.push({ code: "grant_unknown_object", ok: false, book: grant.book, object: grant.object,
        grantId: grant.id, detail: "grant references an object absent from the packed book" });
      orphanGrants.push(grant);
      continue;
    }
    const partyOk = grant.lender === book.lender && grant.receiver === book.receiver;
    if (!partyOk) {
      checks.push({ code: "grant_party_mismatch", ok: false, book: grant.book, object: grant.object,
        grantId: grant.id,
        detail: "grant parties " + grant.lender + "/" + grant.receiver +
          " do not match the loan " + book.lender + "/" + book.receiver });
    }
    checks.push({ code: "authorization_binding", ok: true, book: grant.book, object: grant.object,
      grantId: grant.id, detail: "grant " + grant.id + " bound to " + key +
        " (" + grant.uses.join("+") + ", review " + grant.review + ")" });
    const list = validGrants.get(key) ?? [];
    list.push(grant);
    validGrants.set(key, list);
  }

  const condIndex = condition ? conditionIndex(condition) : new Map<string, ConditionBinding & { object: string }>();
  if (condition) {
    for (const book of condition.books) {
      const record = records.get(book.book);
      if (!record) {
        checks.push({ code: "condition_unknown_object", ok: false, book: book.book,
          detail: "condition audit references a book absent from the frozen handoff" });
        continue;
      }
      for (const row of book.objects) {
        if (!record.items.some(item => item.object === row.object)) {
          checks.push({ code: "condition_unknown_object", ok: false, book: book.book, object: row.object,
            detail: "condition source references an object absent from the packed book" });
        } else {
          checks.push({ code: "condition_binding", ok: true, book: book.book, object: row.object,
            detail: "condition source ends at " + row.state +
              (row.initial ? " initial=" + row.initial : "") + (row.final ? " final=" + row.final : "") });
        }
      }
    }
    checks.push({ code: "condition_handoff", ok: condition.handoff === handoffChecksum,
      detail: condition.handoff === handoffChecksum
        ? "condition source is bound to the sealed handoff"
        : "condition source is bound to a different handoff" });
  }

  const books: BookHandover[] = [];
  const queues: HandoverQueues = {
    internalPickup: [], exhibition: [], pendingDisplayReview: [], withheld: [],
  };
  let displayReleased = 0;
  let studyReleased = 0;
  let displayPendingReview = 0;
  let withheld = 0;
  let publicItems = 0;

  for (const record of [...records.values()].sort((a, b) => order(a.book, b.book))) {
    const objectRows: ObjectHandover[] = [];
    for (const item of record.items) {
      const key = record.book + "/" + item.object;
      const crateRow = record.crates.find(row => row.crate === item.crate);
      const crateScope = catalogScope.crates.get(item.crate);
      const policy = catalogScope.loans.get(record.book)?.pieces.find(piece => piece.object === item.object);
      const condRow = condIndex.get(key) ?? null;

      const gates: string[] = [];
      if (item.state !== "accepted") {
        gates.push("object_" + item.state);
      }
      if (!crateRow || crateRow.inspection.state !== "confirmed") {
        gates.push("crate_" + (crateRow?.inspection.state ?? "missing"));
      }
      if (condRow && condRow.state !== "ready") {
        gates.push("condition_" + condRow.state);
      }

      const bindings: GrantBinding[] = (validGrants.get(key) ?? []).map(grant => ({
        id: grant.id, uses: grant.uses, kind: grant.kind, review: grant.review,
        ...(grant.reviewId ? { reviewId: grant.reviewId } : {}),
        ...(grant.minute !== undefined ? { minute: grant.minute } : {}),
        digest: grantDigest(grant),
        partyOk: grant.lender === record.lender && grant.receiver === record.receiver,
      }));

      const verdicts = {} as Record<Purpose, PurposeVerdict>;
      for (const purpose of PURPOSES) {
        const touched = bindings.filter(binding => binding.uses.includes(purpose));
        const ids = touched.map(binding => binding.id);
        const usable = touched.filter(binding => binding.partyOk);
        const complete = usable.filter(binding => binding.review === "confirmed");
        const pending = usable.filter(binding => binding.review === "pending");
        if (gates.length > 0) {
          verdicts[purpose] = verdict(purpose, "held", gates, ids);
        } else if (complete.length > 0) {
          verdicts[purpose] = verdict(purpose, "released", [], ids);
          if (purpose === "display") displayReleased += 1;
          if (purpose === "study") studyReleased += 1;
        } else if (pending.length > 0) {
          verdicts[purpose] = verdict(purpose, "pending_review", ["receiver_review_pending"], ids);
          if (purpose === "display") displayPendingReview += 1;
        } else {
          verdicts[purpose] = verdict(purpose, "not_authorized", ["purpose_not_granted"], ids);
        }
      }

      const display = verdicts.display;
      const study = verdicts.study;
      let handling: Handling;
      if (display.state === "released") {
        handling = "display_release";
        publicItems += 1;
      } else if (display.state === "pending_review") {
        handling = "display_pending_review";
      } else if (study.state === "released") {
        handling = "internal_release";
      } else {
        handling = "withheld";
        withheld += 1;
      }

      objectRows.push({
        book: record.book, object: item.object, crate: item.crate,
        seal: crateScope?.seal ?? "", label: policy?.display ?? item.object,
        physicalState: item.state, observedMass: item.observedMass, evidence: item.span,
        crateInspection: crateRow?.inspection ?? { state: "missing", witness: [] },
        condition: condRow ? { state: condRow.state, initial: condRow.initial, final: condRow.final } : null,
        grants: bindings, verdicts, handling,
      });

      const identity = {
        book: record.book, object: item.object, crate: item.crate,
        seal: crateScope?.seal ?? "", label: policy?.display ?? item.object,
      };
      const laneEntry = (purpose: Purpose): QueueEntry => ({
        ...identity,
        grantIds: verdicts[purpose].grantIds,
        reasons: verdicts[purpose].reasons,
      });
      if (verdicts.study.state === "released") {
        queues.internalPickup.push(laneEntry("study"));
      }
      if (verdicts.display.state === "released") {
        queues.exhibition.push(laneEntry("display"));
      }
      if (handling === "display_pending_review") {
        queues.pendingDisplayReview.push(laneEntry("display"));
      }
      if (handling === "withheld") {
        queues.withheld.push({
          ...identity,
          grantIds: [...new Set([...verdicts.study.grantIds, ...verdicts.display.grantIds])].sort(order),
          reasons: [...new Set([...verdicts.study.reasons, ...verdicts.display.reasons])],
        });
      }
    }
    books.push({
      book: record.book, lender: record.lender, receiver: record.receiver,
      reportState: record.state, received: record.received, proof: record.proof,
      objects: objectRows.sort((a, b) => order(a.object, b.object)),
    });
  }

  const sourceCheckFailures = checks.filter(check => !check.ok).length;
  return {
    format: PURPOSE_HANDOVER_FORMAT, edition: report.edition, concludedAt,
    handoff: handoffChecksum, authorizationDigest: authDigest, catalogDigest,
    conditionChecksum: sources.condition ? hash(canonical(sources.condition)) : null,
    books, queues, orphanGrants: orphanGrants.sort((a, b) => order(a.id, b.id)),
    sourceChecks: checks,
    summary: {
      objects: books.reduce((sum, book) => sum + book.objects.length, 0),
      displayReleased, studyReleased, displayPendingReview, withheld, publicItems,
      sourceCheckFailures,
    },
  };
}

/** 从按用途结论投影公开领取凭据；字段白名单保证内部记录不可能混入。 */
export function projectCredential(conclusion: HandoverConclusion, purpose: Purpose): PublicCredential {
  if (purpose !== "display" && purpose !== "study") {
    throw new Error("invalid credential purpose");
  }
  const receiverOf = new Map(conclusion.books.map(book => [book.book, book.receiver]));
  const items: PublicPickupItem[] = [];
  const receivers = new Set<string>();
  for (const book of conclusion.books) {
    for (const object of book.objects) {
      if (object.verdicts[purpose].state !== "released") {
        continue;
      }
      items.push({ book: object.book, object: object.object, crate: object.crate,
        seal: object.seal, label: object.label });
      receivers.add(receiverOf.get(object.book) ?? book.receiver);
    }
  }
  if (receivers.size !== 1) {
    throw new Error("credential spans more than one receiving museum");
  }
  items.sort((a, b) => order(a.book, b.book) || order(a.object, b.object));
  return {
    format: PUBLIC_CREDENTIAL_FORMAT, purpose, receiver: [...receivers][0] ?? "",
    concludedAt: conclusion.concludedAt, handoff: conclusion.handoff,
    authorizationDigest: conclusion.authorizationDigest, edition: conclusion.edition,
    items, count: items.length,
  };
}

async function loadConditionAudit(file: string): Promise<ConditionAudit> {
  const envelope = fields(await readJson(file), ["checksum", "audit"], "condition archive envelope");
  const checksum = sha(envelope.checksum, "condition archive checksum");
  const audit = fields(envelope.audit, ["format", "cutoff", "handoff", "input", "books", "rejected"],
    "condition audit");
  if (audit.format !== "loan-condition-audit/1") {
    throw new Error("unknown condition audit format");
  }
  if (hash(canonical(audit)) !== checksum) {
    throw new Error("condition audit checksum does not match");
  }
  sha(audit.handoff, "condition handoff");
  natural(audit.cutoff, "condition audit minute");
  return audit as unknown as ConditionAudit;
}

export async function prepare(files: PurposeFiles) {
  const [envelope, catalogRaw, authorizationRaw] = await Promise.all([
    archived(files.report), readJson(files.catalog), readJson(files.authorizations),
  ]);
  const catalogScope = catalog(catalogRaw);
  const catalogDigest = hash(canonical(catalogRaw));
  const condition = files.condition ? await loadConditionAudit(files.condition) : null;
  return {
    report: envelope.report, handoffChecksum: envelope.checksum, catalogScope, catalogDigest,
    authorizationRaw, condition,
  };
}

export async function handoverConclusion(files: PurposeFiles, at: number): Promise<HandoverConclusion> {
  natural(at, "handover minute");
  return buildHandover(await prepare(files), at);
}

export interface CredentialEnvelope {
  checksum: string;
  credential: PublicCredential;
}

export async function issueCredential(
  files: PurposeFiles, at: number, purpose: Purpose, destination: string,
): Promise<CredentialEnvelope> {
  const conclusion = await handoverConclusion(files, at);
  const credential = projectCredential(conclusion, purpose);
  const envelope: CredentialEnvelope = { checksum: hash(canonical(credential)), credential };
  await writeOnce(destination, envelope);
  return envelope;
}

export async function verifyCredential(files: PurposeFiles, destination: string) {
  const saved = fields(await readJson(destination), ["checksum", "credential"], "public credential envelope");
  const checksum = sha(saved.checksum, "public credential checksum");
  const credential = fields(saved.credential,
    ["format", "purpose", "receiver", "concludedAt", "handoff", "authorizationDigest", "edition",
      "items", "count"], "public credential") as unknown as PublicCredential;
  if (credential.format !== PUBLIC_CREDENTIAL_FORMAT) {
    throw new Error("unknown public credential format");
  }
  if (hash(canonical(credential)) !== checksum) {
    throw new Error("public credential payload or checksum does not match");
  }
  const purpose = credential.purpose;
  if (purpose !== "study" && purpose !== "display") {
    throw new Error("invalid credential purpose");
  }
  const sources = await prepare(files);
  const conclusion = buildHandover(sources, natural(credential.concludedAt, "credential minute"));
  const expected = projectCredential(conclusion, purpose);
  if (hash(canonical(expected)) !== checksum) {
    throw new Error("public credential cannot be reproduced from the frozen handoff and authorization records");
  }
  if (credential.count !== credential.items.length || expected.count !== credential.count) {
    throw new Error("public credential item count does not match its rows");
  }
  return { verified: true as const, checksum, purpose, count: credential.count };
}

export interface DossierEnvelope {
  checksum: string;
  dossier: InternalDossier;
}

export type InternalDossier = Omit<HandoverConclusion, "format"> & {
  format: typeof INTERNAL_DOSSIER_FORMAT;
};

export async function issueDossier(files: PurposeFiles, at: number, destination: string): Promise<DossierEnvelope> {
  const conclusion = await handoverConclusion(files, at);
  const dossier: InternalDossier = { ...conclusion, format: INTERNAL_DOSSIER_FORMAT };
  const envelope: DossierEnvelope = { checksum: hash(canonical(dossier)), dossier };
  await writeOnce(destination, envelope);
  return envelope;
}

export async function verifyDossier(files: PurposeFiles, destination: string, diary?: string) {
  const saved = fields(await readJson(destination), ["checksum", "dossier"], "internal dossier envelope");
  const checksum = sha(saved.checksum, "internal dossier checksum");
  const dossier = fields(saved.dossier,
    ["format", "edition", "concludedAt", "handoff", "authorizationDigest", "catalogDigest",
      "conditionChecksum", "books", "queues", "orphanGrants", "sourceChecks", "summary"],
    "internal dossier");
  if (dossier.format !== INTERNAL_DOSSIER_FORMAT) {
    throw new Error("unknown internal dossier format");
  }
  if (hash(canonical(dossier)) !== checksum) {
    throw new Error("internal dossier payload or checksum does not match");
  }
  if (diary) {
    if (!files.condition) {
      throw new Error("diary replay requires the issued condition audit");
    }
    await verifyCondition(files.report, diary, files.condition);
  }
  const sources = await prepare(files);
  const expectedConclusion = buildHandover(sources, natural(dossier.concludedAt, "dossier minute"));
  const expected: InternalDossier = { ...expectedConclusion, format: INTERNAL_DOSSIER_FORMAT };
  if (hash(canonical(expected)) !== checksum) {
    throw new Error("internal dossier cannot be reproduced from the frozen handoff, catalog, authorization and condition sources");
  }
  return { verified: true as const, checksum, sourceChecks: expectedConclusion.sourceChecks,
    summary: expectedConclusion.summary };
}

// 语义别名，便于现场脚本与外部核验按不同命名调用同一套结论/凭据/档卷流程。
export const purposeHandover = handoverConclusion;
export const issuePublicCredential = issueCredential;
export const verifyPublicCredential = verifyCredential;
export const issueInternalDossier = issueDossier;
export const verifyInternalDossier = verifyDossier;
export const buildPurposeHandover = buildHandover;
export const projectPublicCredential = projectCredential;
