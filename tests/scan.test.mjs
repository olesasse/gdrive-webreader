import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { unexpectedAdvisories } from '../scripts/audit-report.mjs';
import { scanRepository } from '../scripts/scan-tokens.mjs';
import { findTokenKinds } from '../scripts/token-patterns.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('credential shapes are recognized and public ids are not', () => {
  assert.deepEqual(findTokenKinds('ya29.' + 'A'.repeat(30)), ['Google OAuth access token']);
  assert.deepEqual(findTokenKinds('AIza' + 'a'.repeat(35)), ['Google API key']);
  assert.ok(findTokenKinds('-----BEGIN ' + 'PRIVATE KEY-----').includes('Private key'));
  assert.deepEqual(findTokenKinds('ghp_' + 'a'.repeat(36)), ['GitHub token']);
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.deepEqual(findTokenKinds(readme), []);
  assert.deepEqual(findTokenKinds('Login tokens belong in ~/.clasprc.json'), []);
  const lock = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
  assert.deepEqual(findTokenKinds(lock), []);
});

test('this repository has no tokens in history or uncommitted files', () => {
  assert.deepEqual(scanRepository(root), []);
});

test('production advisories fail and stale allowlist entries fail', () => {
  const prod = {
    vulnerabilities: {
      leftPad: { via: [{ url: 'https://github.com/advisories/GHSA-prod-0000-0000' }] },
    },
  };
  const devOnly = {
    vulnerabilities: {
      clasp: { via: [{ url: 'https://github.com/advisories/GHSA-dev-0000-0000' }] },
    },
  };
  const all = {
    vulnerabilities: {
      leftPad: { via: [{ url: 'https://github.com/advisories/GHSA-prod-0000-0000' }] },
      clasp: { via: [{ url: 'https://github.com/advisories/GHSA-dev-0000-0000' }] },
    },
  };
  assert.deepEqual(
    unexpectedAdvisories({ vulnerabilities: {} }, devOnly, ['GHSA-dev-0000-0000']),
    [],
  );
  assert.ok(
    unexpectedAdvisories(prod, all, ['GHSA-dev-0000-0000']).some((item) =>
      item.includes('production'),
    ),
  );
  assert.ok(
    unexpectedAdvisories({ vulnerabilities: {} }, all, []).some((item) =>
      item.includes('not allowlisted'),
    ),
  );
  assert.ok(
    unexpectedAdvisories({ vulnerabilities: {} }, { vulnerabilities: {} }, ['GHSA-old']).some(
      (item) => item.includes('no longer reported'),
    ),
  );
});
