import readline from "node:readline";
import {
  analyzeExplainPlan,
  estimatePgvectorHnsw,
  lintMigrationSql,
  rewriteSafeMigration,
  scanMigrationsDirectory,
} from "./analyzer.mjs";
import { formatMarkdown } from "./formatters.mjs";

const SERVER_INFO = { name: "pg-migration-guard-mcp", version: "1.0.0" };
const PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "lint_migration_sql",
    description:
      "Lint a raw PostgreSQL SQL migration for blocking locks, missing CONCURRENTLY clauses, non-NULL column rewrites, unvalidated constraints, missing lock_timeout, and unsafe drops across 12 rules (PG-001..PG-012).",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "Raw PostgreSQL SQL DDL statements." },
        fileName: { type: "string", description: "Optional virtual filename for reports." },
        format: { type: "string", enum: ["json", "markdown"], description: "Output format (default: json)." },
      },
      required: ["sql"],
    },
  },
  {
    name: "scan_migrations_directory",
    description:
      "Recursively scan a local migrations directory (or single .sql file) for PostgreSQL zero-downtime DDL hazards.",
    inputSchema: {
      type: "object",
      properties: {
        directory: { type: "string", description: "Directory or .sql file path (defaults to '.')." },
        format: { type: "string", enum: ["markdown", "json"], description: "Output format (default: markdown)." },
      },
    },
  },
  {
    name: "rewrite_safe_migration",
    description:
      "Automatically rewrite unsafe PostgreSQL DDL into zero-downtime SQL with lock_timeout, CONCURRENTLY, and NOT VALID + VALIDATE CONSTRAINT.",
    inputSchema: {
      type: "object",
      properties: {
        sql: { type: "string", description: "Unsafe SQL DDL migration text to rewrite." },
      },
      required: ["sql"],
    },
  },
  {
    name: "analyze_explain_plan",
    description:
      "Inspect PostgreSQL EXPLAIN ANALYZE output (and optional SQL query) for sequential scans, disk sorts, and filter discards, and synthesize a CREATE INDEX CONCURRENTLY statement.",
    inputSchema: {
      type: "object",
      properties: {
        explainText: { type: "string", description: "Raw EXPLAIN or EXPLAIN ANALYZE output." },
        sqlText: { type: "string", description: "Optional SQL query for predicate column extraction." },
      },
      required: ["explainText"],
    },
  },
  {
    name: "estimate_pgvector_hnsw",
    description:
      "Size RAM, HNSW graph overhead, maintenance_work_mem, and shared_buffers for PostgreSQL pgvector workloads (fp32, halfvec, bit).",
    inputSchema: {
      type: "object",
      properties: {
        vectors: { type: "number", description: "Total vector row count." },
        dimensions: { type: "number", description: "Vector dimensions (default: 1536)." },
        m: { type: "number", description: "HNSW graph degree m (default: 16)." },
        quantization: { type: "string", enum: ["fp32", "halfvec", "bit"], description: "Vector storage quantization." },
      },
      required: ["vectors"],
    },
  },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function textResult(data) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }] };
}

function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "notifications/initialized" || method === "$/cancelRequest") return;

  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO },
    });
  }

  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });

  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};

    try {
      if (toolName === "lint_migration_sql") {
        const report = lintMigrationSql(args.sql, args.fileName || "migration.sql");
        const out = args.format === "markdown" ? formatMarkdown(report) : report;
        return send({ jsonrpc: "2.0", id, result: textResult(out) });
      }
      if (toolName === "scan_migrations_directory") {
        const report = scanMigrationsDirectory(args.directory || ".");
        const out = args.format === "json" ? report : formatMarkdown(report);
        return send({ jsonrpc: "2.0", id, result: textResult(out) });
      }
      if (toolName === "rewrite_safe_migration") {
        return send({ jsonrpc: "2.0", id, result: textResult(rewriteSafeMigration(args.sql)) });
      }
      if (toolName === "analyze_explain_plan") {
        return send({
          jsonrpc: "2.0",
          id,
          result: textResult(analyzeExplainPlan(args.explainText, args.sqlText || "")),
        });
      }
      if (toolName === "estimate_pgvector_hnsw") {
        return send({ jsonrpc: "2.0", id, result: textResult(estimatePgvectorHnsw(args)) });
      }
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${toolName}` } });
    } catch (err) {
      return send({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] },
      });
    }
  }

  if (id !== undefined) {
    return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

export function startMcpServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      handleRequest(JSON.parse(trimmed));
    } catch (err) {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
      });
    }
  });
}
