#!/usr/bin/env node
import { scanMigrationsDirectory } from "../src/analyzer.mjs";
import { formatMarkdown } from "../src/formatters.mjs";
import { startMcpServer } from "../src/mcp.mjs";

const args = process.argv.slice(2);
if (args.includes("--mcp")) {
  startMcpServer();
} else if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: pg-migration-guard [path] [--json] [--fail-on <low|medium|high|critical>] [--mcp]");
  process.exit(0);
} else if (args.includes("--version") || args.includes("-v")) {
  console.log("1.0.0");
  process.exit(0);
} else {
  const target = args.find((a) => !a.startsWith("-")) || ".";
  const asJson = args.includes("--json");
  const failIdx = args.indexOf("--fail-on");
  const failThreshold = failIdx >= 0 ? (args[failIdx + 1] || "").toLowerCase() : null;
  const rank = { low: 1, medium: 2, high: 3, critical: 4 };

  const report = scanMigrationsDirectory(target);
  console.log(asJson ? JSON.stringify(report, null, 2) : formatMarkdown(report));

  if (failThreshold && rank[failThreshold]) {
    const minRank = rank[failThreshold];
    if (report.findings.some((f) => (rank[f.severity] || 0) >= minRank)) {
      process.exit(2);
    }
  }
}
