# pg-migration-guard-mcp

[![npm version](https://img.shields.io/npm/v/@adamblansett/pg-migration-guard-mcp.svg)](https://www.npmjs.com/package/@adamblansett/pg-migration-guard-mcp)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-active-brightgreen)](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.adamblansett/pg-migration-guard-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> Zero-dependency CLI and stdio MCP server for PostgreSQL zero-downtime migration linting, safe SQL rewrites, EXPLAIN index analysis, and `pgvector` HNSW RAM sizing.

> **Important Migration Safety Disclaimer (Test in Staging & Back Up First):**
> `pg-migration-guard-mcp` is an automated PostgreSQL migration linting and sizing aid provided **"as is"**, without warranty of any kind, under the MIT License. Checks and SQL rewrite suggestions **do not guarantee zero-downtime safety, index optimality, or prevention of data loss**; always test in staging and maintain verified backups before production DDL changes.
> **AI & Automated Output Notice:** AI models and automated tools can make mistakes—outputs may be inaccurate, incomplete, outdated, or hallucinated and do not constitute financial, investment, accounting, tax, legal, or other professional advice. Always verify results independently with a qualified professional before acting or relying on them.
> **No Liability (Use at Your Own Risk):** Neither the author nor any contributors shall be held liable for any direct, indirect, incidental, consequential, financial, or other damages, losses, penalties, or decisions arising from the use of or reliance on this software or its outputs.

## Exposed MCP Tools (`stdio`)

| Tool | What it does |
|---|---|
| `lint_migration_sql` | Evaluates raw PostgreSQL DDL against 12 deterministic lock & safety rules (`PG-001`..`PG-012`) |
| `scan_migrations_directory` | Recursively scans a repo or migrations folder for `.sql` hazards |
| `rewrite_safe_migration` | Rewrites unsafe DDL to add `SET lock_timeout`, `CONCURRENTLY`, and `NOT VALID` + `VALIDATE CONSTRAINT` |
| `analyze_explain_plan` | Detects sequential scans, disk sorts, and high-discard filters in `EXPLAIN ANALYZE`, suggesting `CREATE INDEX CONCURRENTLY` |
| `estimate_pgvector_hnsw` | Sizes vector RAM, HNSW graph overhead, `maintenance_work_mem`, and `shared_buffers` across `fp32`, `halfvec`, and `bit` |

## Client Configuration (Claude Desktop / Cursor / Antigravity)

```json
{
  "mcpServers": {
    "pg-migration-guard": {
      "command": "npx",
      "args": ["-y", "@adamblansett/pg-migration-guard-mcp", "--mcp"]
    }
  }
}
```

Or run directly from GitHub:

```json
{
  "mcpServers": {
    "pg-migration-guard": {
      "command": "npx",
      "args": ["-y", "-p", "github:adamblansett/pg-migration-guard-mcp#v1.0.0", "pg-migration-guard-mcp"]
    }
  }
}
```

## CLI Usage

```bash
node bin/cli.mjs ./migrations --fail-on high
```

## Need a Full 48-Hour Production Readiness Audit?

Shipping schema changes against high-traffic production PostgreSQL? Pair automated DDL linting with a human-led architecture, indexing, and zero-downtime reliability audit:

- **Self-Serve Audit Portal:** [https://audit.adamblansett.com/](https://audit.adamblansett.com/)
- **Fixed-Fee Architecture & Security Stabilization:** [https://adamblansett.com/audit/](https://adamblansett.com/audit/)

## License

MIT
