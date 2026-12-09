import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findTokenKinds } from './token-patterns.mjs';

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
}

function gitOrEmpty(root, args) {
  try {
    return git(root, args);
  } catch (err) {
    if (err && err.status === 1) return '';
    throw err;
  }
}

function record(findings, location, text) {
  for (const kind of findTokenKinds(text)) {
    findings.push(`${location}: ${kind}`);
  }
}

function scanHistory(root, findings) {
  const commits = git(root, ['rev-list', '--all']).split('\n').filter(Boolean);
  for (const commit of commits) {
    const listed = gitOrEmpty(root, ['grep', '-I', '-n', '-e', '.', commit]);
    for (const line of listed.split('\n')) {
      if (!line) continue;
      const first = line.indexOf(':');
      const second = line.indexOf(':', first + 1);
      const third = line.indexOf(':', second + 1);
      if (first < 0 || second < 0 || third < 0) continue;
      const file = line.slice(first + 1, second);
      const lineNo = line.slice(second + 1, third);
      const text = line.slice(third + 1);
      record(findings, `${commit.slice(0, 9)}:${file}:${lineNo}`, text);
    }
  }
}

function scanDiff(root, findings) {
  const diff = gitOrEmpty(root, ['diff', '-U0', 'HEAD']);
  let file = '';
  let lineNo = 0;
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) {
      file = line.slice(6);
      inHunk = false;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) {
      lineNo = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || !file || line.startsWith('\\')) continue;
    if (line.startsWith('+')) {
      record(findings, `worktree:${file}:${lineNo}`, line.slice(1));
      lineNo += 1;
    } else if (!line.startsWith('-')) {
      lineNo += 1;
    }
  }
}

function scanUntracked(root, findings) {
  const listed = git(root, ['ls-files', '-o', '--exclude-standard', '-z']);
  for (const relative of listed.split('\0')) {
    if (!relative) continue;
    const absolute = path.join(root, relative);
    const bytes = fs.readFileSync(absolute);
    if (bytes.includes(0)) continue;
    const lines = bytes.toString('utf8').split('\n');
    lines.forEach((text, index) => {
      record(findings, `worktree:${relative}:${index + 1}`, text);
    });
  }
}

export function scanRepository(root) {
  const findings = [];
  scanHistory(root, findings);
  scanDiff(root, findings);
  scanUntracked(root, findings);
  return findings;
}

function main() {
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const findings = scanRepository(root);
  if (findings.length > 0) {
    console.error('Token scan failed:');
    for (const finding of findings) console.error(finding);
    process.exit(1);
  }
  console.log('tokens: no tokens in git history or uncommitted files');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
