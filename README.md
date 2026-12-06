# pg-migration-guard-mcp

> Zero-dependency CLI and stdio MCP server for PostgreSQL zero-downtime migration linting, safe SQL rewrites, EXPLAIN index analysis, and `pgvector` HNSW RAM sizing.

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

## License

MIT
