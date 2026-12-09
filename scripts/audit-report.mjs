export function advisoryIds(report) {
  const ids = new Set();
  const vulnerabilities = (report && report.vulnerabilities) || {};
  for (const vulnerability of Object.values(vulnerabilities)) {
    for (const via of vulnerability.via || []) {
      if (!via || typeof via !== 'object' || !via.url) continue;
      const id = via.url.split('/').filter(Boolean).pop();
      if (id) ids.add(id);
    }
  }
  return ids;
}

// Production advisories always fail. A dev-only advisory fails unless it is
// listed. A listed advisory that npm no longer reports fails too, so the
// list cannot silently go stale.
export function unexpectedAdvisories(prodReport, allReport, allowlist) {
  const prod = advisoryIds(prodReport);
  const all = advisoryIds(allReport);
  const allowed = new Set(allowlist);
  const problems = [];
  for (const id of [...prod].sort()) {
    problems.push(`${id} affects a production dependency`);
  }
  for (const id of [...all].sort()) {
    if (!prod.has(id) && !allowed.has(id)) problems.push(`${id} is not allowlisted`);
  }
  for (const id of [...allowed].sort()) {
    if (!all.has(id)) problems.push(`${id} is allowlisted but no longer reported`);
  }
  return problems;
}
