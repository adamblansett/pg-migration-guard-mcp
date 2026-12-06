import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  analyzeExplainPlan,
  estimatePgvectorHnsw,
  lintMigrationSql,
  rewriteSafeMigration,
  scanMigrationsDirectory,
} from "../src/analyzer.mjs";

test("lintMigrationSql flags all 12 hazardous DDL patterns", () => {
  const sql = `
    BEGIN;
    CREATE INDEX idx_orders_user ON orders (user_id);
    DROP INDEX idx_legacy_user;
    ALTER TABLE orders ALTER COLUMN amount TYPE numeric(18,2);
    ALTER TABLE orders ADD COLUMN org_id uuid NOT NULL;
    ALTER TABLE orders ADD CONSTRAINT chk_amt CHECK (amount >= 0);
    ALTER TABLE orders DROP COLUMN legacy_note;
    TRUNCATE TABLE temp_events;
    ALTER TABLE orders RENAME COLUMN note TO notes;
    ALTER TABLE orders ADD COLUMN created_local TIMESTAMP;
    CREATE INDEX CONCURRENTLY idx_orders_tenant ON orders (tenant_id);
    COMMIT;
  `;
  const report = lintMigrationSql(sql, "001_unsafe.sql");
  const ruleIds = new Set(report.findings.map((f) => f.ruleId));

  for (let i = 1; i <= 12; i += 1) {
    const id = `PG-${String(i).padStart(3, "0")}`;
    assert.ok(ruleIds.has(id), `Expected rule ${id} to trigger`);
  }
  assert.equal(report.riskLevel, "critical");
});

test("rewriteSafeMigration converts blocking DDL into CONCURRENTLY and NOT VALID", () => {
  const unsafe = `
    BEGIN;
    CREATE INDEX idx_users_org ON users (org_id);
    ALTER TABLE orders ADD CONSTRAINT fk_org FOREIGN KEY (org_id) REFERENCES orgs(id);
    COMMIT;
  `;
  const res = rewriteSafeMigration(unsafe);
  assert.match(res.rewrittenSql, /SET lock_timeout = '2s';/);
  assert.match(res.rewrittenSql, /CREATE INDEX CONCURRENTLY idx_users_org/);
  assert.match(res.rewrittenSql, /NOT VALID;/);
  assert.match(res.rewrittenSql, /VALIDATE CONSTRAINT fk_org;/);
  assert.doesNotMatch(res.rewrittenSql, /^BEGIN;/m);
});

test("analyzeExplainPlan detects Seq Scan and synthesizes CONCURRENTLY index", () => {
  const explain = `
    Seq Scan on invoices  (cost=0.00..24100.00 rows=42000 width=64)
      Filter: ((tenant_id = 'acme') AND (status = 'open'))
      Rows Removed by Filter: 88200
  `;
  const res = analyzeExplainPlan(
    explain,
    "SELECT id FROM invoices WHERE tenant_id = $1 AND status = 'open';",
  );
  assert.ok(res.issuesCount >= 2);
  assert.match(res.recommendedIndexSql, /CREATE INDEX CONCURRENTLY/);
  assert.match(res.recommendedIndexSql, /on invoices/i);
  assert.match(res.recommendedIndexSql, /tenant_id/);
});

test("estimatePgvectorHnsw sizes RAM for fp32 and halfvec", () => {
  const fp32 = estimatePgvectorHnsw({ vectors: 1_000_000, dimensions: 1536, m: 16, quantization: "fp32" });
  const half = estimatePgvectorHnsw({ vectors: 1_000_000, dimensions: 1536, m: 16, quantization: "halfvec" });
  assert.ok(fp32.estimatedTotalGb > half.estimatedTotalGb);
  assert.ok(half.recommendedSettings.ef_search >= 64);
});

test("scanMigrationsDirectory scans .sql files recursively", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-guard-"));
  try {
    const sub = path.join(tmpDir, "migrations");
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, "0001.sql"), "CREATE INDEX idx_a ON a(b);");
    const report = scanMigrationsDirectory(tmpDir);
    assert.equal(report.filesScanned, 1);
    assert.ok(report.findings.some((f) => f.ruleId === "PG-001"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("stdio MCP server handles initialize, tools/list, and tools/call", async () => {
  const child = spawn(process.execPath, ["bin/mcp.mjs"], {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "lint_migration_sql", arguments: { sql: "CREATE INDEX idx_x ON x(y);" } },
    })}\n`,
  );

  for (let i = 0; i < 40 && responses.length < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
  }
  child.kill();

  assert.equal(responses.length, 3);
  assert.equal(responses[0].result.serverInfo.name, "pg-migration-guard-mcp");
  assert.equal(responses[1].result.tools.length, 5);
  const toolOut = JSON.parse(responses[2].result.content[0].text);
  assert.ok(toolOut.findings.some((f) => f.ruleId === "PG-001"));
});
