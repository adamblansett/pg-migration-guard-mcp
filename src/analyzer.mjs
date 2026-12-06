import fs from "node:fs";
import path from "node:path";

const IGNORE_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "coverage", ".venv"]);
const SEVERITY_WEIGHT = { critical: 30, high: 20, medium: 10, low: 4 };
const SEVERITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };

function stripComments(sql) {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

function getLineNumber(text, index) {
  return text.slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

export function lintMigrationSql(sql, fileName = "migration.sql") {
  if (typeof sql !== "string" || !sql.trim()) {
    throw new Error("Migration SQL must be a non-empty string.");
  }

  const clean = stripComments(sql);
  const findings = [];
  const lockModes = new Set();

  const pushFinding = ({ ruleId, severity, lockMode, message, line, recommendation }) => {
    findings.push({ ruleId, severity, lockMode, file: fileName, line, message, recommendation });
    if (lockMode) lockModes.add(lockMode);
  };

  // PG-001: CREATE [UNIQUE] INDEX without CONCURRENTLY
  for (const m of clean.matchAll(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(?!\s+(?:CONCURRENTLY|IF\s+NOT\s+EXISTS\s+CONCURRENTLY))/gi)) {
    if (!/CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(m[0])) {
      pushFinding({
        ruleId: "PG-001",
        severity: "high",
        lockMode: "SHARE",
        line: getLineNumber(sql, m.index ?? 0),
        message: "CREATE INDEX without CONCURRENTLY blocks concurrent INSERT/UPDATE/DELETE operations.",
        recommendation: "Rewrite to CREATE INDEX CONCURRENTLY outside an explicit transaction block.",
      });
    }
  }

  // PG-002: DROP INDEX without CONCURRENTLY
  for (const m of clean.matchAll(/\bDROP\s+INDEX\b(?!\s+CONCURRENTLY\b)/gi)) {
    pushFinding({
      ruleId: "PG-002",
      severity: "high",
      lockMode: "ACCESS EXCLUSIVE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "DROP INDEX without CONCURRENTLY acquires an ACCESS EXCLUSIVE lock on the parent table.",
      recommendation: "Use DROP INDEX CONCURRENTLY IF EXISTS <index_name>; outside a transaction.",
    });
  }

  // PG-003: ALTER TABLE ... ALTER COLUMN ... TYPE
  for (const m of clean.matchAll(/\bALTER\s+TABLE\b[\s\S]*?\bALTER\s+(?:COLUMN\s+)?\w+\s+(?:SET\s+DATA\s+)?TYPE\b/gi)) {
    pushFinding({
      ruleId: "PG-003",
      severity: "critical",
      lockMode: "ACCESS EXCLUSIVE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "ALTER COLUMN TYPE typically rewrites the entire table under an ACCESS EXCLUSIVE lock.",
      recommendation: "Use expand-contract: add a new column, backfill in batches with dual-writes, then swap.",
    });
  }

  // PG-004: ADD COLUMN ... NOT NULL without DEFAULT
  for (const m of clean.matchAll(/\bADD\s+(?:COLUMN\s+)?\w+\s+[^;]*\bNOT\s+NULL\b/gi)) {
    if (!/\bDEFAULT\b/i.test(m[0])) {
      pushFinding({
        ruleId: "PG-004",
        severity: "high",
        lockMode: "ACCESS EXCLUSIVE",
        line: getLineNumber(sql, m.index ?? 0),
        message: "ADD COLUMN ... NOT NULL without DEFAULT fails on populated tables or forces heavy rewrite locks.",
        recommendation: "Add column nullable, backfill in batches, add CHECK (col IS NOT NULL) NOT VALID, then VALIDATE CONSTRAINT.",
      });
    }
  }

  // PG-005: ADD CONSTRAINT ... CHECK / FOREIGN KEY without NOT VALID
  for (const m of clean.matchAll(/\bADD\s+CONSTRAINT\b[^;]*\b(?:CHECK|FOREIGN\s+KEY)\b[^;]*/gi)) {
    if (!/\bNOT\s+VALID\b/i.test(m[0])) {
      pushFinding({
        ruleId: "PG-005",
        severity: "high",
        lockMode: "SHARE ROW EXCLUSIVE",
        line: getLineNumber(sql, m.index ?? 0),
        message: "Adding CHECK or FOREIGN KEY constraint without NOT VALID scans the whole table while blocking writes.",
        recommendation: "Append NOT VALID to ADD CONSTRAINT, then run ALTER TABLE ... VALIDATE CONSTRAINT ... in a second statement.",
      });
    }
  }

  // PG-006: Destructive DROP TABLE / DROP COLUMN
  for (const m of clean.matchAll(/\b(?:DROP\s+TABLE|ALTER\s+TABLE\b[\s\S]*?\bDROP\s+COLUMN)\b/gi)) {
    pushFinding({
      ruleId: "PG-006",
      severity: "critical",
      lockMode: "ACCESS EXCLUSIVE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "Destructive DROP TABLE/COLUMN breaks running old-version pods during rolling deploys and causes data loss.",
      recommendation: "Stop reading/writing the target first across an entire deploy window, archive snapshot, then drop in off-peak rollout.",
    });
  }

  // PG-007: TRUNCATE or VACUUM FULL
  for (const m of clean.matchAll(/\b(?:TRUNCATE\s+(?:TABLE\s+)?\w+|VACUUM\s+FULL)\b/gi)) {
    pushFinding({
      ruleId: "PG-007",
      severity: "critical",
      lockMode: "ACCESS EXCLUSIVE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "TRUNCATE or VACUUM FULL holds an ACCESS EXCLUSIVE lock blocking all reads and writes.",
      recommendation: "Avoid VACUUM FULL in migrations; use pg_repack or incremental batch deletes.",
    });
  }

  // PG-008: ALTER TABLE without SET lock_timeout
  if (/\bALTER\s+TABLE\b/i.test(clean) && !/\bSET\s+(?:LOCAL\s+)?lock_timeout\b/i.test(clean)) {
    pushFinding({
      ruleId: "PG-008",
      severity: "medium",
      lockMode: "ACCESS EXCLUSIVE",
      line: 1,
      message: "ALTER TABLE runs without SET lock_timeout, risking a lock-queue pileup blocking all traffic.",
      recommendation: "Prepend SET lock_timeout = '2s'; and retry safely in CI/CD.",
    });
  }

  // PG-009: Heavy DDL without SET statement_timeout
  if (/\b(?:ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|VALIDATE\s+CONSTRAINT)\b/i.test(clean) && !/\bSET\s+(?:LOCAL\s+)?statement_timeout\b/i.test(clean)) {
    pushFinding({
      ruleId: "PG-009",
      severity: "medium",
      lockMode: "SHARE UPDATE EXCLUSIVE",
      line: 1,
      message: "Table-wide DDL runs without explicit SET statement_timeout safeguard.",
      recommendation: "Prepend SET statement_timeout = '30s'; (or '0' explicitly only for CONCURRENTLY index builds).",
    });
  }

  // PG-010: CONCURRENTLY inside explicit BEGIN ... COMMIT block
  if (/\bBEGIN\s*;/i.test(clean) && /\bCONCURRENTLY\b/i.test(clean)) {
    pushFinding({
      ruleId: "PG-010",
      severity: "high",
      lockMode: "NONE (Runtime Error)",
      line: 1,
      message: "CREATE/DROP INDEX CONCURRENTLY cannot execute inside a BEGIN ... COMMIT transaction block.",
      recommendation: "Remove BEGIN/COMMIT around CONCURRENTLY statements or split into an autocommit migration file.",
    });
  }

  // PG-011: RENAME TABLE / RENAME COLUMN
  for (const m of clean.matchAll(/\bRENAME\s+(?:TO|COLUMN)\b/gi)) {
    pushFinding({
      ruleId: "PG-011",
      severity: "medium",
      lockMode: "ACCESS EXCLUSIVE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "Renaming tables or columns immediately breaks active application instances using old identifiers.",
      recommendation: "Use expand-contract or create a compatibility VIEW while migrating application queries.",
    });
  }

  // PG-012: TIMESTAMP without TIME ZONE
  for (const m of clean.matchAll(/\bTIMESTAMP\b(?!\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE)/gi)) {
    pushFinding({
      ruleId: "PG-012",
      severity: "low",
      lockMode: "NONE",
      line: getLineNumber(sql, m.index ?? 0),
      message: "Bare TIMESTAMP omits timezone context and is sensitive to session TimeZone drift.",
      recommendation: "Prefer TIMESTAMPTZ (TIMESTAMP WITH TIME ZONE) for all persisted instants.",
    });
  }

  const rawScore = findings.reduce((sum, f) => sum + (SEVERITY_WEIGHT[f.severity] || 5), 0);
  const riskScore = Math.min(100, rawScore);
  const maxRank = findings.reduce((max, f) => Math.max(max, SEVERITY_RANK[f.severity] || 0), 0);
  const riskLevel =
    maxRank >= 4 ? "critical" : maxRank === 3 ? "high" : maxRank === 2 ? "medium" : maxRank === 1 ? "low" : "safe";

  return {
    fileName,
    riskScore,
    riskLevel,
    lockModes: [...lockModes],
    summary: findings.length === 0 ? "No zero-downtime migration hazards detected." : `${findings.length} migration risk finding(s) detected (max severity: ${riskLevel}).`,
    findings,
  };
}

function collectSqlFiles(dirPath, out = []) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectSqlFiles(full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".sql")) {
      out.push(full);
    }
  }
  return out;
}

export function scanMigrationsDirectory(directory) {
  const absDir = path.resolve(directory);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Target path does not exist: ${directory}`);
  }
  const stat = fs.statSync(absDir);
  const files = stat.isFile() ? [absDir] : collectSqlFiles(absDir);

  const allFindings = [];
  let maxRiskScore = 0;
  let highestRank = 0;

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf8");
    if (!content.trim()) continue;
    const rel = stat.isFile() ? path.basename(filePath) : path.relative(absDir, filePath).replace(/\\/g, "/");
    const res = lintMigrationSql(content, rel);
    maxRiskScore = Math.max(maxRiskScore, res.riskScore);
    for (const f of res.findings) {
      allFindings.push(f);
      highestRank = Math.max(highestRank, SEVERITY_RANK[f.severity] || 0);
    }
  }

  const riskLevel =
    highestRank >= 4 ? "critical" : highestRank === 3 ? "high" : highestRank === 2 ? "medium" : highestRank === 1 ? "low" : "safe";

  return {
    directory: absDir,
    filesScanned: files.length,
    riskScore: maxRiskScore,
    riskLevel,
    countsBySeverity: {
      critical: allFindings.filter((f) => f.severity === "critical").length,
      high: allFindings.filter((f) => f.severity === "high").length,
      medium: allFindings.filter((f) => f.severity === "medium").length,
      low: allFindings.filter((f) => f.severity === "low").length,
    },
    findings: allFindings,
  };
}

export function rewriteSafeMigration(sql) {
  if (typeof sql !== "string" || !sql.trim()) {
    throw new Error("Migration SQL must be a non-empty string.");
  }
  const originalReport = lintMigrationSql(sql, "input.sql");
  let rewritten = sql.trim();

  // Rewrite CREATE [UNIQUE] INDEX -> CONCURRENTLY
  rewritten = rewritten.replace(
    /\bCREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY\b)/gi,
    (_, uniq) => `CREATE ${uniq ? "UNIQUE " : ""}INDEX CONCURRENTLY `,
  );

  // Rewrite DROP INDEX -> CONCURRENTLY
  rewritten = rewritten.replace(/\bDROP\s+INDEX\s+(?!CONCURRENTLY\b)/gi, "DROP INDEX CONCURRENTLY ");

  // Rewrite ADD CONSTRAINT ... CHECK / FOREIGN KEY -> append NOT VALID + hint
  const validations = [];
  rewritten = rewritten.replace(
    /\bALTER\s+TABLE\s+([^\s;]+)\s+ADD\s+CONSTRAINT\s+([^\s;]+)\s+((?:CHECK|FOREIGN\s+KEY)[^;]*);/gi,
    (full, tbl, cname, body) => {
      if (/\bNOT\s+VALID\b/i.test(body)) return full;
      validations.push(`ALTER TABLE ${tbl} VALIDATE CONSTRAINT ${cname};`);
      return `ALTER TABLE ${tbl} ADD CONSTRAINT ${cname} ${body.trim()} NOT VALID;`;
    },
  );

  if (validations.length > 0) {
    rewritten = `${rewritten}\n${validations.join("\n")}`;
  }

  const usesConcurrently = /\bCONCURRENTLY\b/i.test(rewritten);
  if (usesConcurrently) {
    rewritten = rewritten
      .replace(/^\s*BEGIN\s*;\s*\r?\n?/gim, "")
      .replace(/\r?\n?\s*COMMIT\s*;\s*$/gim, "")
      .trim();
  }

  const prefixLines = [];
  if (/\bALTER\s+TABLE\b/i.test(rewritten) && !/\block_timeout\b/i.test(rewritten)) {
    prefixLines.push("SET lock_timeout = '2s';");
  }
  if (!usesConcurrently && !/\bstatement_timeout\b/i.test(rewritten)) {
    prefixLines.push("SET statement_timeout = '30s';");
  } else if (usesConcurrently && !/\bstatement_timeout\b/i.test(rewritten)) {
    prefixLines.push("-- Note: Run CONCURRENTLY statements outside a transaction (autocommit).");
    prefixLines.push("SET lock_timeout = '2s';");
  }

  if (/\bDROP\s+(?:TABLE|COLUMN)\b/i.test(rewritten)) {
    prefixLines.push("-- WARNING: Verify zero application reads/writes before executing destructive DROP.");
  }

  const finalSql = prefixLines.length > 0 ? `${prefixLines.join("\n")}\n\n${rewritten}` : rewritten;
  return {
    originalFindingsCount: originalReport.findings.length,
    riskLevel: originalReport.riskLevel,
    rewrittenSql: finalSql,
    notes: originalReport.findings.map((f) => `[${f.ruleId}] ${f.recommendation}`),
  };
}

export function analyzeExplainPlan(explainText, sqlText = "") {
  if (typeof explainText !== "string" || !explainText.trim()) {
    throw new Error("EXPLAIN output must be a non-empty string.");
  }

  const issues = [];
  const tableMatches = [...explainText.matchAll(/\bSeq Scan on\s+([a-zA-Z0-9_."]+)/gi)].map((m) =>
    m[1].replace(/"/g, ""),
  );
  if (tableMatches.length > 0) {
    issues.push({
      type: "sequential_scan",
      severity: "high",
      tables: [...new Set(tableMatches)],
      summary: `Sequential scan detected on table(s): ${[...new Set(tableMatches)].join(", ")}.`,
    });
  }

  if (/\bSort Method:\s+external/i.test(explainText)) {
    issues.push({
      type: "disk_sort",
      severity: "medium",
      summary: "External disk sort detected; add supporting ORDER BY index or raise work_mem cautiously.",
    });
  }

  const discardedMatches = [...explainText.matchAll(/Rows Removed by Filter:\s+(\d+)/gi)].map((m) => Number(m[1]));
  const maxDiscarded = Math.max(0, ...discardedMatches);
  if (maxDiscarded >= 5000) {
    issues.push({
      type: "high_filter_discard",
      severity: "high",
      rowsRemoved: maxDiscarded,
      summary: `Filter discarded ${maxDiscarded.toLocaleString()} rows after heap scan; missing selective index.`,
    });
  }

  if (/\bNested Loop\b/i.test(explainText) && /rows=\d{5,}/i.test(explainText)) {
    issues.push({
      type: "large_nested_loop",
      severity: "medium",
      summary: "Large Nested Loop join detected; check join-key indexes and ANALYZE statistics.",
    });
  }

  // Synthesize CONCURRENT index suggestion from SQL predicates
  const targetTable = tableMatches[0] || (sqlText.match(/\bFROM\s+([a-zA-Z0-9_]+)/i)?.[1] ?? "target_table");
  const filterCols = [];
  const colRegex = /\b(?:WHERE|AND|ORDER\s+BY)\s+(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?([a-zA-Z_][a-zA-Z0-9_]*)\b/gi;
  for (const m of (sqlText || "").matchAll(colRegex)) {
    const col = m[1].toLowerCase();
    if (!filterCols.includes(col)) filterCols.push(col);
  }
  const indexCols = filterCols.length > 0 ? filterCols.slice(0, 3) : ["created_at"];
  const idxName = `idx_${targetTable.replace(/[^a-zA-Z0-9_]/g, "_")}_${indexCols.join("_")}`.slice(0, 62);
  const recommendedIndexSql =
    issues.length > 0
      ? `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idxName} ON ${targetTable} (${indexCols.join(", ")});`
      : null;

  return {
    issuesCount: issues.length,
    issues,
    targetTable,
    recommendedIndexSql,
  };
}

export function estimatePgvectorHnsw({ vectors, dimensions = 1536, m = 16, quantization = "fp32" }) {
  const count = Number(vectors);
  const dims = Number(dimensions);
  const graphM = Number(m);
  if (!Number.isFinite(count) || count <= 0) throw new Error("vectors must be a positive number.");
  if (!Number.isFinite(dims) || dims <= 0) throw new Error("dimensions must be a positive number.");
  if (!Number.isFinite(graphM) || graphM < 4) throw new Error("m must be >= 4.");

  const bytesPerDimMap = { fp32: 4, float32: 4, halfvec: 2, fp16: 2, bit: 0.125 };
  const qKey = String(quantization || "fp32").toLowerCase();
  const bytesPerDim = bytesPerDimMap[qKey];
  if (!bytesPerDim) {
    throw new Error(`Unsupported quantization '${quantization}'. Use fp32, halfvec, or bit.`);
  }

  const rawVectorBytes = count * dims * bytesPerDim;
  // HNSW upper + base layer neighbor links (~2 * m pointers * 8 bytes + page overhead)
  const graphBytes = count * graphM * 10 * 1.15;
  const totalBytes = rawVectorBytes + graphBytes;
  const mb = totalBytes / (1024 * 1024);
  const gb = totalBytes / (1024 * 1024 * 1024);
  const recommendedMaintWorkMemMb = Math.max(256, Math.ceil(mb * 1.25));
  const recommendedSharedBuffersGb = Math.max(1, Number((gb * 2).toFixed(2)));

  return {
    vectors: count,
    dimensions: dims,
    m: graphM,
    quantization: qKey,
    rawVectorMb: Number((rawVectorBytes / (1024 * 1024)).toFixed(2)),
    hnswGraphMb: Number((graphBytes / (1024 * 1024)).toFixed(2)),
    estimatedTotalMb: Number(mb.toFixed(2)),
    estimatedTotalGb: Number(gb.toFixed(3)),
    recommendedSettings: {
      maintenance_work_mem: `${recommendedMaintWorkMemMb}MB`,
      shared_buffers: `${recommendedSharedBuffersGb}GB`,
      ef_search: Math.max(40, graphM * 4),
    },
  };
}
