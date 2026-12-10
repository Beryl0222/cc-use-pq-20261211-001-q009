import { resolve } from "node:path";
import { archived, issue, preview, trace, verify, type Inputs } from "./dispatch/archive.js";
import { conditionLog, saveCondition, verifyCondition } from "./custody/condition-log.js";
import { issueUnloading, unloading, verifyUnloading } from "./custody/unloading.js";
import { documentLedger, reconcileLedger } from "./dispatch/ledger.js";
import { compareHandoffs } from "./dispatch/revisions.js";
import {
  handoverConclusion, issueCredential, issueDossier, verifyCredential, verifyDossier,
  type PurposeFiles,
} from "./dispatch/handover.js";
import { id, natural } from "./catalog/schema.js";

function options(values: string[]) {
  if (values.length % 2 !== 0) {
    throw new Error("options require values");
  }
  const output = new Map<string, string>();
  for (let i = 0; i < values.length; i += 2) {
    const name = values[i];
    const value = values[i + 1];
    if (!name.startsWith("--") || output.has(name) || !value) {
      throw new Error("invalid or repeated argument " + name);
    }
    output.set(name, value);
  }
  return output;
}

function take(values: Map<string, string>, name: string, fallback?: string): string {
  const value = values.get(name) ?? fallback;
  if (value === undefined) {
    throw new Error("missing " + name);
  }
  values.delete(name);
  return value;
}

function number(value: string, label: string) {
  if (!/^(0|[1-9][0-9]{0,8})$/.test(value)) {
    throw new Error("invalid " + label);
  }
  return natural(Number(value), label);
}

function inputs(values: Map<string, string>): Inputs {
  const file = (name: string) => resolve(take(values, name));
  return { catalog: file("--catalog"), receipts: file("--receipts"), inventory: file("--inventory"),
    plan: file("--plan"), width: number(take(values, "--width", "8192"), "read width") };
}

function ensureEmpty(args: Map<string, string>) {
  if (args.size) {
    throw new Error("unrecognized option " + args.keys().next().value);
  }
}

async function main(argv: string[]) {
  const [action, ...flags] = argv;
  const args = options(flags);

  if (action === "compare") {
    const before = resolve(take(args, "--before"));
    const after = resolve(take(args, "--after"));
    ensureEmpty(args);
    return compareHandoffs(before, after);
  }
  if (action === "condition" || action === "issue-condition") {
    const report = resolve(take(args, "--report"));
    const diary = resolve(take(args, "--diary"));
    const cutoff = number(take(args, "--at"), "condition cutoff");
    if (action === "issue-condition") {
      const destination = resolve(take(args, "--out"));
      ensureEmpty(args);
      return saveCondition(report, diary, cutoff, destination);
    }
    ensureEmpty(args);
    return conditionLog(report, diary, cutoff);
  }
  if (["unloading", "issue-unloading", "verify-unloading"].includes(action)) {
    const report = resolve(take(args, "--report"));
    const receipts = resolve(take(args, "--receipts"));
    if (action === "verify-unloading") {
      const destination = resolve(take(args, "--out"));
      ensureEmpty(args);
      return verifyUnloading(report, receipts, destination);
    }
    const cutoff = number(take(args, "--at"), "unloading cutoff");
    if (action === "issue-unloading") {
      const destination = resolve(take(args, "--out"));
      ensureEmpty(args);
      return issueUnloading(report, receipts, cutoff, destination);
    }
    ensureEmpty(args);
    return unloading(report, receipts, cutoff);
  }
  if (action === "ledger" || action === "issue-ledger") {
    const report = resolve(take(args, "--report"));
    const ledger = resolve(take(args, "--ledger"));
    if (action === "issue-ledger") {
      const destination = resolve(take(args, "--out"));
      ensureEmpty(args);
      return documentLedger(report, ledger, destination);
    }
    ensureEmpty(args);
    return reconcileLedger(report, ledger);
  }
  if (action === "verify-condition") {
    const report = resolve(take(args, "--report"));
    const diary = resolve(take(args, "--diary"));
    const destination = resolve(take(args, "--out"));
    ensureEmpty(args);
    return verifyCondition(report, diary, destination);
  }
  if (["handover", "purpose-handover", "purpose"].includes(action)) {
    const files: PurposeFiles = {
      report: resolve(take(args, "--report")),
      catalog: resolve(take(args, "--catalog")),
      authorizations: resolve(take(args, "--authorizations")),
      condition: take(args, "--condition", "") || undefined,
    };
    const at = number(take(args, "--at"), "handover minute");
    ensureEmpty(args);
    return handoverConclusion(files, at);
  }
  if (["issue-credential", "issue-public-credential"].includes(action)) {
    const files: PurposeFiles = {
      report: resolve(take(args, "--report")),
      catalog: resolve(take(args, "--catalog")),
      authorizations: resolve(take(args, "--authorizations")),
      condition: take(args, "--condition", "") || undefined,
    };
    const purpose = take(args, "--purpose");
    if (purpose !== "study" && purpose !== "display") {
      throw new Error("invalid --purpose (study or display)");
    }
    const at = number(take(args, "--at"), "handover minute");
    const destination = resolve(take(args, "--out"));
    ensureEmpty(args);
    return issueCredential(files, at, purpose, destination);
  }
  if (["verify-credential", "verify-public-credential"].includes(action)) {
    const files: PurposeFiles = {
      report: resolve(take(args, "--report")),
      catalog: resolve(take(args, "--catalog")),
      authorizations: resolve(take(args, "--authorizations")),
      condition: take(args, "--condition", "") || undefined,
    };
    const destination = resolve(take(args, "--out"));
    ensureEmpty(args);
    return verifyCredential(files, destination);
  }
  if (["issue-dossier", "issue-internal-dossier"].includes(action)) {
    const files: PurposeFiles = {
      report: resolve(take(args, "--report")),
      catalog: resolve(take(args, "--catalog")),
      authorizations: resolve(take(args, "--authorizations")),
      condition: take(args, "--condition", "") || undefined,
    };
    const at = number(take(args, "--at"), "dossier minute");
    const destination = resolve(take(args, "--out"));
    ensureEmpty(args);
    return issueDossier(files, at, destination);
  }
  if (["verify-dossier", "verify-internal-dossier"].includes(action)) {
    const files: PurposeFiles = {
      report: resolve(take(args, "--report")),
      catalog: resolve(take(args, "--catalog")),
      authorizations: resolve(take(args, "--authorizations")),
      condition: take(args, "--condition", "") || undefined,
    };
    const destination = resolve(take(args, "--out"));
    const diary = take(args, "--diary", "") || undefined;
    ensureEmpty(args);
    return verifyDossier(files, destination, diary);
  }
  if (action === "trace") {
    const path = resolve(take(args, "--report"));
    const sources = resolve(take(args, "--inventory"));
    const book = id(take(args, "--book"), "book");
    const item = id(take(args, "--object"), "object");
    ensureEmpty(args);
    return trace(path, sources, book, item);
  }
  if (action === "read") {
    const file = resolve(take(args, "--report"));
    ensureEmpty(args);
    return archived(file);
  }
  if (action !== "preview" && action !== "issue" && action !== "verify") {
    throw new Error("choose preview, issue, verify, read, trace, compare, condition, " +
      "issue-condition, verify-condition, unloading, issue-unloading, verify-unloading, " +
      "ledger, issue-ledger, handover, issue-credential, verify-credential, " +
      "issue-dossier or verify-dossier");
  }
  const source = inputs(args);
  if (action === "verify") {
    const file = resolve(take(args, "--report"));
    ensureEmpty(args);
    return verify(source, file);
  }
  const minute = number(take(args, "--at"), "decision minute");
  if (action === "issue") {
    const file = resolve(take(args, "--report"));
    ensureEmpty(args);
    return issue(source, minute, file);
  }
  ensureEmpty(args);
  return preview(source, minute);
}

try {
  const result = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exitCode = 1;
}
