import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unexpectedAdvisories } from './audit-report.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function npmAudit(omitDev) {
  const args = ['audit', '--json'];
  if (omitDev) args.push('--omit=dev');
  const result = spawnSync('npm', args, { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  let report;
  try {
    report = JSON.parse(result.stdout || '{}');
  } catch {
    throw new Error((result.stderr || result.stdout || 'npm audit returned no JSON').trim());
  }
  if (report.error) {
    throw new Error(report.error.summary || report.error.detail || 'npm audit failed');
  }
  return report;
}

const allowlist = JSON.parse(
  fs.readFileSync(path.join(root, 'scripts/dev-audit-allowlist.json'), 'utf8'),
);
const problems = unexpectedAdvisories(npmAudit(true), npmAudit(false), allowlist.advisories || []);
if (problems.length > 0) {
  console.error('Vulnerability scan failed:');
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log('audit: no unallowlisted vulnerabilities');
