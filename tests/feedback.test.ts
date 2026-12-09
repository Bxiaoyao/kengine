import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDatabase, Repository } from "../src/db/index.js";
import { applyFeedback, loadDomainBlacklist } from "../src/pipeline/feedback.js";
import type { KnowledgeEnvelope } from "../src/schemas/index.js";

const envelope: KnowledgeEnvelope = {
  item_type: "BLOG",
  title: "分层检索评估",
  one_line_summary: "对照长短尾查询集的表现",
  knowledge_delta: "将长尾查询单列可以观察分层影响",
  candidate_claims: ["分层能发现汇总指标隐藏的回归"],
  evidence_quotes: ["分层之后发现长尾回归。"],
  scores: { specificity: 8, novelty: 9, timeliness: 8, anti_ad: 9, total: 8.5 },
  payload: {
    core_thesis: "对照不同类型的搜索流量",
    key_tradeoffs: [],
    counter_intuitive_points: [],
    applicable_scenarios: ["搜索词含大量长尾样本"],
    limitations_or_bias: "这里只有一个站点的数据",
  },
};

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "kengine-feedback-"));
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const topic = repo.createTopicWithNodes({ name: "搜索评估", domain_type: "OPEN_TECH" }, [{
    code: "L3-01", stage: "L3", title: "分组检索评估", deliverable: "提交回归对照表",
  }]);
  const [node] = repo.listNodes(topic.id);
  const run = repo.startRun({ topic_id: topic.id, node_id: node.id });
  const blacklistPath = join(directory, "domain_blacklist.json");

  function insertItem(id: string, candidate_claims = envelope.candidate_claims) {
    const source_url = `https://example.test/${id}`;
    const { document } = repo.recordRawDocument({ run_id: run.id, node_id: node.id, canonical_url: source_url });
    return repo.insertKnowledgeItem({
      id, topic_id: topic.id, node_id: node.id, raw_doc_id: document.id, source_url,
      envelope: { ...envelope, candidate_claims },
    });
  }

  return {
    directory, db, repo, node, run, blacklistPath, insertItem,
    close() {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

describe("feedback", () => {
  it("confirms explicit claims, deduplicates the ledger and keeps source rows", () => {
    const state = fixture();
    try {
      const shared = envelope.candidate_claims[0];
      const first = state.insertItem("first", [shared, "固定查询样本才可比较"]);
      const second = state.insertItem("second", [shared, "每类都应报告置信区间"]);
      const unrated = state.insertItem("third");
      const options = {
        approveClaims: ` ${first.id}, ${second.id}, ${first.id} `,
        rate: [`${first.id}=useful`, `${second.id}=meh`, `${first.id}=useful`],
      };
      expect(applyFeedback(state, options)).toEqual({ confirmed: 4, domains: [], rated: 2 });
      expect(applyFeedback(state, options)).toEqual({ confirmed: 0, domains: [], rated: 0 });
      expect(state.repo.listConfirmedClaims(state.node.id).map(({ claim_text }) => claim_text)).toEqual([
        "每类都应报告置信区间", shared, "固定查询样本才可比较",
      ]);
      expect(state.db.prepare("SELECT count(*) FROM known_claims WHERE confirmed_by_user = 1").pluck().get()).toBe(4);
      expect(state.repo.getKnowledgeItem(first.id)?.user_rating).toBe("useful");
      expect(state.repo.getKnowledgeItem(second.id)?.user_rating).toBe("meh");
      expect(state.repo.getKnowledgeItem(unrated.id)?.user_rating).toBe("unrated");
      expect(state.repo.listCandidateClaims(state.run.id)).toHaveLength(1);
      expect(existsSync(state.blacklistPath)).toBe(false);
    } finally {
      state.close();
    }
  });

  it("adds normalized domains and subdomains with stable atomic file writes", () => {
    const state = fixture();
    try {
      expect(loadDomainBlacklist(state.blacklistPath)).toEqual(new Set());
      writeFileSync(state.blacklistPath, '\uFEFF["Z.example.com.", "z.example.com"]');
      expect(loadDomainBlacklist(state.blacklistPath)).toEqual(new Set(["z.example.com"]));
      expect(applyFeedback(state, { banDomain: "子.例子.测试, a.example.com, Z.EXAMPLE.COM, A.example.com." })).toEqual({
        confirmed: 0, rated: 0, domains: ["a.example.com", "xn--i8s.xn--fsqu00a.xn--0zwm56d"],
      });
      const sorted = ["a.example.com", "xn--i8s.xn--fsqu00a.xn--0zwm56d", "z.example.com"];
      expect(Array.from(loadDomainBlacklist(state.blacklistPath))).toEqual(sorted);
      expect(readFileSync(state.blacklistPath, "utf8")).toBe(`${JSON.stringify(sorted, null, 2)}\n`);
      expect(applyFeedback(state, { banDomain: "Z.example.com" }).domains).toEqual([]);
      expect(readdirSync(state.directory)).toEqual(["domain_blacklist.json"]);
    } finally {
      state.close();
    }
  });

  it("rejects invalid or unknown feedback as a unit before changing the database or file", () => {
    const state = fixture();
    try {
      const item = state.insertItem("item");
      expect(() => applyFeedback(state, {
        approveClaims: `${item.id},missing-a`, rate: [`${item.id}=trash`, "missing-b=meh"], banDomain: "example.com",
      })).toThrow("missing-a, missing-b");
      expect(() => applyFeedback(state, { rate: [`${item.id}=useful`, `${item.id}=trash`] })).toThrow("冲突的评分");
      expect(() => applyFeedback(state, { rate: [`${item.id}=unrated`] })).toThrow("--rate");
      for (const domain of ["https://example.com", "*.example.com", "example.com/path", "localhost", "127.0.0.1", "example.com:443"]) {
        expect(() => applyFeedback(state, { banDomain: domain })).toThrow("无效域名");
      }
      expect(state.repo.getKnowledgeItem(item.id)?.user_rating).toBe("unrated");
      expect(state.repo.listConfirmedClaims(state.node.id)).toEqual([]);
      expect(existsSync(state.blacklistPath)).toBe(false);
    } finally {
      state.close();
    }
  });

  it("reports a malformed existing blacklist without ever replacing it with an empty list", () => {
    const state = fixture();
    try {
      const item = state.insertItem("item");
      for (const contents of ["[", "{}", '["example.com", null]', '["https://example.com"]']) {
        writeFileSync(state.blacklistPath, contents);
        expect(() => loadDomainBlacklist(state.blacklistPath)).toThrow("域名黑名单");
        expect(() => applyFeedback(state, { approveClaims: item.id, rate: [`${item.id}=trash`], banDomain: "spam.example" }))
          .toThrow("域名黑名单");
        expect(readFileSync(state.blacklistPath, "utf8")).toBe(contents);
      }
      expect(state.repo.getKnowledgeItem(item.id)?.user_rating).toBe("unrated");
      expect(state.repo.listConfirmedClaims(state.node.id)).toEqual([]);
    } finally {
      state.close();
    }
  });

  it("restores the blacklist when SQLite rejects the transaction at commit", () => {
    const state = fixture();
    try {
      const item = state.insertItem("item");
      state.db.exec(`
        CREATE TABLE feedback_guard (
          required_item TEXT REFERENCES knowledge_items(id) DEFERRABLE INITIALLY DEFERRED
        );
        CREATE TRIGGER invalid_feedback AFTER UPDATE OF user_rating ON knowledge_items
        BEGIN INSERT INTO feedback_guard VALUES ('invalid'); END;
      `);
      const options = { approveClaims: item.id, rate: [`${item.id}=trash`], banDomain: "spam.example" };
      expect(() => applyFeedback(state, options)).toThrow(/FOREIGN KEY/);
      expect(existsSync(state.blacklistPath)).toBe(false);

      const original = '["existing.example"]';
      writeFileSync(state.blacklistPath, original);
      expect(() => applyFeedback(state, options)).toThrow(/FOREIGN KEY/);
      expect(readFileSync(state.blacklistPath, "utf8")).toBe(original);
      expect(state.repo.getKnowledgeItem(item.id)?.user_rating).toBe("unrated");
      expect(state.repo.listConfirmedClaims(state.node.id)).toEqual([]);
    } finally {
      state.close();
    }
  });
});

describe("frontier pass accounting", () => {
  it("advances an associated frontier within its collected count and participates in rollback", () => {
    const state = fixture();
    try {
      const input = {
        node_id: state.node.id, query_text: "RRF 基准", query_hash: "abc", intent_type: "TUTORIAL" as const,
        adapter_name: "search", results_fetched: 1,
      };
      const unassociated = state.repo.addSearchFrontier(input);
      const frontier = state.repo.addSearchFrontier({ ...input, run_id: state.run.id });
      expect(() => state.repo.incrementSearchFrontierPassed(unassociated.id)).toThrow(unassociated.id);
      expect(() => state.repo.incrementSearchFrontierPassed("unknown")).toThrow("unknown");

      expect(() => state.repo.transaction(() => {
        state.insertItem("rollback");
        state.repo.incrementSearchFrontierPassed(frontier.id);
        throw new Error("rollback test");
      })).toThrow("rollback test");
      expect(state.repo.getKnowledgeItem("rollback")).toBeUndefined();
      expect(state.repo.listSearchFrontiers(state.node.id).find(({ id }) => id === frontier.id)?.results_passed).toBe(0);
      expect(state.repo.incrementSearchFrontierPassed(frontier.id)).toMatchObject({ results_passed: 1, run_id: state.run.id });
      expect(() => state.repo.incrementSearchFrontierPassed(frontier.id)).toThrow(frontier.id);
    } finally {
      state.close();
    }
  });
});
