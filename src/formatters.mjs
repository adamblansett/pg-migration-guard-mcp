export function formatMarkdown(report) {
  const lines = [];
  if ("directory" in report) {
    lines.push("# PostgreSQL Migration Guard Report");
    lines.push("");
    lines.push(`- **Target:** \`${report.directory}\``);
    lines.push(`- **SQL files scanned:** ${report.filesScanned}`);
    lines.push(`- **Risk level:** ${report.riskLevel.toUpperCase()} (score ${report.riskScore}/100)`);
    lines.push(
      `- **Findings:** critical=${report.countsBySeverity.critical}, high=${report.countsBySeverity.high}, medium=${report.countsBySeverity.medium}, low=${report.countsBySeverity.low}`,
    );
    lines.push("");
  } else {
    lines.push(`# Migration Audit: ${report.fileName}`);
    lines.push("");
    lines.push(`- **Risk level:** ${report.riskLevel.toUpperCase()} (score ${report.riskScore}/100)`);
    lines.push(`- **Lock modes:** ${report.lockModes.length ? report.lockModes.join(", ") : "NONE"}`);
    lines.push(`- **Summary:** ${report.summary}`);
    lines.push("");
  }

  if (report.findings.length === 0) {
    lines.push("No blocking DDL hazards detected.");
    return lines.join("\n");
  }

  lines.push("## Findings");
  for (const f of report.findings) {
    lines.push(
      `- **[${f.ruleId}] (${f.severity.toUpperCase()})** \`${f.file}:${f.line}\` [${f.lockMode}] — ${f.message}`,
    );
    lines.push(`  - Fix: ${f.recommendation}`);
  }
  return lines.join("\n");
}
