// Patterns for credentials that must not be committed. The pieces of the
// private-key marker are concatenated so this file does not contain a
// literal key header.
const privateKey = new RegExp(
  '-----BEGIN ' + '(?:RSA |OPENSSH |EC |DSA |ENCRYPTED )?PRIVATE KEY-----',
);

const patterns = [
  ['Google OAuth access token', /ya29\.[0-9A-Za-z_-]{20,}/],
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/],
  ['Private key', privateKey],
  ['GitHub token', /ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|gho_[A-Za-z0-9]{36}/],
  ['Slack token', /xox[baprs]-[0-9A-Za-z-]{10,}/],
  ['AWS access key id', /AKIA[0-9A-Z]{16}/],
  ['Google refresh token', /1\/\/[0-9A-Za-z_-]{20,}/],
  ['npm token', /npm_[A-Za-z0-9]{36}/],
  [
    'Credential assignment',
    /["']?(?:access_token|refresh_token|client_secret|private_key)["']?\s*[:=]\s*["'][^"']{12,}["']/,
  ],
];

export function findTokenKinds(text) {
  const found = [];
  for (const [name, pattern] of patterns) {
    if (pattern.test(text)) found.push(name);
  }
  return found;
}
