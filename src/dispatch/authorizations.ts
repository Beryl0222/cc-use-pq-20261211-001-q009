import { canonical, fields, id, list, unique } from "../catalog/schema.js";
import { hash } from "../wire/frame.js";

/**
 * 用途授权登记。同一组来件上的每份授权按 (book, object) 指向实物；
 * 一份授权可以覆盖一个或多个用途（库内学习 study / 公开展出 display）。
 * review 表示接收馆对授权本身的复核状态：confirmed 才构成完整批准，
 * pending 即“补充授权已允许用途、但接收馆复核尚未完成”的待核情形。
 */
export const PURPOSES = ["study", "display"] as const;
export type Purpose = (typeof PURPOSES)[number];
export type GrantKind = "standard" | "supplementary";
export type ReviewState = "confirmed" | "pending";

export interface Grant {
  id: string;
  book: string;
  object: string;
  uses: Purpose[];
  kind: GrantKind;
  lender: string;
  receiver: string;
  review: ReviewState;
  reviewId?: string;
  minute?: number;
}

export const AUTHORIZATION_FORMAT = "loan-authorizations/1";

function purpose(value: unknown): Purpose {
  if (value !== "study" && value !== "display") {
    throw new Error("invalid authorization purpose");
  }
  return value;
}

function grant(raw: unknown): Grant {
  const row = fields(raw, ["id", "book", "object", "uses", "kind", "lender", "receiver",
    "review", "reviewId", "minute"], "authorization grant");
  const uses = list(row.uses, 8, purpose);
  if (uses.length === 0) {
    throw new Error("authorization grant has no permitted use");
  }
  if (new Set(uses).size !== uses.length) {
    throw new Error("authorization grant repeats a purpose");
  }
  const kind = row.kind;
  if (kind !== "standard" && kind !== "supplementary") {
    throw new Error("unknown authorization kind");
  }
  const review = row.review;
  if (review !== "confirmed" && review !== "pending") {
    throw new Error("invalid receiving museum review state");
  }
  const result: Grant = {
    id: id(row.id, "grant id"),
    book: id(row.book, "book"),
    object: id(row.object, "object"),
    uses: [...uses].sort((a, b) => PURPOSES.indexOf(a) - PURPOSES.indexOf(b)),
    kind,
    lender: id(row.lender, "lender"),
    receiver: id(row.receiver, "receiver"),
    review,
  };
  if (row.reviewId !== undefined) {
    result.reviewId = id(row.reviewId, "review receipt");
  }
  if (row.minute !== undefined) {
    if (typeof row.minute !== "number" || !Number.isSafeInteger(row.minute) || row.minute < 0) {
      throw new Error("invalid authorization minute");
    }
    result.minute = row.minute;
  }
  if (review === "confirmed" && !result.reviewId) {
    throw new Error("confirmed authorization requires the receiving museum review receipt");
  }
  return result;
}

/** 解析用途授权登记文件的纯数据部分；重复授权号直接拒绝。 */
export function authorizations(raw: unknown): Grant[] {
  const document = fields(raw, ["format", "grants"], "authorization registry");
  if (document.format !== AUTHORIZATION_FORMAT) {
    throw new Error("unknown authorization registry format");
  }
  const grants = list(document.grants, 20_000, grant);
  unique(grants, item => item.id, "authorization grant");
  return grants;
}

/** 整份授权原始文档的规范摘要，用于把凭据/档卷绑定到确切来源。 */
export function authorizationDigest(raw: unknown): string {
  return hash(canonical(raw));
}

/** 单条授权记录的规范摘要；内部档逐件绑定，调换授权时可按号复核。 */
export function grantDigest(grant: Grant): string {
  return hash(canonical(grant));
}

/** 语义别名：解析用途授权登记。 */
export const parseAuthorizations = authorizations;
