import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve } from "node:path";
import { domainToASCII } from "node:url";
import type { KnowledgeItem, Repository } from "../db/index.js";
import type { UserRating } from "../schemas/index.js";

export interface FeedbackOptions {
  approveClaims?: string;
  banDomain?: string;
  rate?: readonly string[];
}

type FeedbackRating = Exclude<UserRating, "unrated">;

function normalizeDomain(input: string): string {
  const hostname = input.trim();
  const validCharacters = /^[\p{L}\p{M}\p{N}.\-。．｡]+$/u;
  const domain = validCharacters.test(hostname) ? domainToASCII(hostname).toLowerCase().replace(/\.$/u, "") : "";
  const labels = domain.split(".");
  const validLabel = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/u;
  if (domain.length > 253 || isIP(domain) || labels.length < 2 || labels.some((label) => !validLabel.test(label))) {
    throw new Error(`无效域名 ${hostname}`);
  }
  return domain;
}

function optionalFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function parseBlacklist(content: string | null, path: string): Set<string> {
  if (content === null) return new Set();
  try {
    const list: unknown = JSON.parse(content.replace(/^\uFEFF/u, ""));
    if (!Array.isArray(list) || !list.every((entry): entry is string => typeof entry === "string")) {
      throw new Error("需要由域名字符串组成的 JSON 数组");
    }
    return new Set(list.map(normalizeDomain));
  } catch {
    throw new Error(`域名黑名单 ${path} 无效，文件内容应为有效域名组成的 JSON 数组`);
  }
}

export function loadDomainBlacklist(path: string): Set<string> {
  return parseBlacklist(optionalFile(path), path);
}

function writeAtomically(path: string, content: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, `.kengine-domain-blacklist-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function commaSeparated(value: string | undefined, option: string): string[] {
  if (value === undefined) return [];
  const values = value.split(",").map((part) => part.trim());
  if (values.includes("")) throw new Error(`${option} 需要逗号分隔的非空值`);
  return [...new Set(values)];
}

function requestedRatings(values: readonly string[]): Map<string, FeedbackRating> {
  const ratings = new Map<string, FeedbackRating>();
  for (const value of values) {
    const [id, rating, extra] = value.split("=").map((part) => part.trim());
    if (!id || extra !== undefined || (rating !== "useful" && rating !== "meh" && rating !== "trash")) {
      throw new Error("--rate 需要 item_id=useful、item_id=meh 或 item_id=trash");
    }
    if (ratings.has(id) && ratings.get(id) !== rating) throw new Error(`知识条目 ${id} 收到了冲突的评分`);
    ratings.set(id, rating);
  }
  return ratings;
}

function verifiedItems(repo: Repository, ids: Iterable<string>): Map<string, KnowledgeItem> {
  const items = new Map<string, KnowledgeItem>();
  const unknown: string[] = [];
  for (const id of ids) {
    const item = repo.getKnowledgeItem(id);
    if (item) items.set(id, item);
    else unknown.push(id);
  }
  if (unknown.length) throw new Error(`找不到知识条目 ${unknown.join(", ")}`);
  return items;
}

interface BlacklistChange {
  before: string | null;
  after: string;
}

export function applyFeedback(
  { repo, blacklistPath }: { repo: Repository; blacklistPath: string },
  options: FeedbackOptions,
): { confirmed: number; domains: string[]; rated: number } {
  const approvals = commaSeparated(options.approveClaims, "--approve-claims");
  const domainsToBan = [...new Set(commaSeparated(options.banDomain, "--ban-domain").map(normalizeDomain))].sort();
  const ratings = requestedRatings(options.rate ?? []);
  const path = resolve(blacklistPath);
  let fileChange: BlacklistChange | undefined;

  try {
    return repo.transaction(() => {
      const items = verifiedItems(repo, new Set([...approvals, ...ratings.keys()]));
      const before = domainsToBan.length ? optionalFile(path) : null;
      const blacklist = parseBlacklist(before, path);
      const domains = domainsToBan.filter((domain) => !blacklist.has(domain));
      const confirmed = repo.confirmClaimsForItems(approvals);
      let rated = 0;
      for (const [id, rating] of ratings) {
        if (items.get(id)?.user_rating !== rating && repo.setKnowledgeItemRating(id, rating)) rated++;
      }
      if (domains.length) {
        const updated = [...blacklist, ...domains].sort();
        const after = `${JSON.stringify(updated, null, 2)}\n`;
        writeAtomically(path, after);
        fileChange = { before, after };
      }
      return { confirmed, domains, rated };
    });
  } catch (error) {
    const change = fileChange;
    if (change) {
      try {
        repo.transaction(() => {
          if (optionalFile(path) !== change.after) throw new Error(`域名黑名单 ${path} 已被并发修改`);
          if (change.before === null) rmSync(path);
          else writeAtomically(path, change.before);
        });
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], `反馈事务失败，无法恢复域名黑名单 ${path}`);
      }
    }
    throw error;
  }
}
