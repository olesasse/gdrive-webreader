import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'espree';

// Apps Script inserts the page with document.write. Two different mistakes
// both surface as "SyntaxError: Failed to execute 'write' on 'Document':
// Unexpected token ';'": a module script, and `<` escaped to `&lt;` by
// getContent(). A classic script then installs top-level functions on window,
// so `function bootLog` replaced the logger and called itself.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const include = /<\?!=\s*include\('([^']+)'\);\s*\?>/g;

function readProjectFile(name) {
  const file = path.join(root, 'src', `${name}.html`);
  if (!fs.existsSync(file)) throw new Error(`src/index.html includes missing file ${name}.html`);
  return fs.readFileSync(file, 'utf8');
}

function includeFunctionBody() {
  const gs = fs.readFileSync(path.join(root, 'src/code.gs'), 'utf8');
  const start = gs.indexOf('function include');
  if (start === -1) throw new Error('code.gs has no include()');
  const next = gs.indexOf('\nfunction ', start + 1);
  return gs.slice(start, next === -1 ? undefined : next);
}

function escapeLikeGetContent(source) {
  // A file that is not wrapped in <script> or <style> is HTML text.
  // getContent() serializes every `<` in that text as `&lt;`.
  if (/<\s*(script|style)\b/i.test(source)) return source;
  return source.replaceAll('<', '&lt;');
}

function assemble(transform) {
  const page = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
  return page.replace(include, (_match, name) => transform(name, readProjectFile(name)));
}

function rawPage() {
  return assemble((_name, source) => source);
}

function scriptsIn(html) {
  const found = [];
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(pattern)) {
    found.push({ attrs: match[1] || '', body: match[2] || '' });
  }
  return found;
}

function inlineScripts(html) {
  return scriptsIn(html).filter((script) => !/\bsrc\s*=/.test(script.attrs));
}

function readerScript(html) {
  const script = inlineScripts(html).find((item) => item.body.includes('boot()'));
  assert.ok(script, 'reader script was not assembled');
  return script;
}

function parseScript(body) {
  return parse(body, { ecmaVersion: 'latest', sourceType: 'script' });
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (typeof node.type === 'string') visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
    if (value && typeof value === 'object') walk(value, visit);
  }
}

function topLevelBindings(ast) {
  const names = [];
  for (const statement of ast.body) {
    if (statement.type === 'FunctionDeclaration' && statement.id) names.push(statement.id.name);
    if (statement.type === 'VariableDeclaration' && statement.kind === 'var') {
      for (const declarator of statement.declarations) {
        if (declarator.id.type === 'Identifier') names.push(declarator.id.name);
      }
    }
  }
  return names;
}

function windowAssignments(ast) {
  const found = new Set();
  walk(ast, (node) => {
    if (node.type !== 'AssignmentExpression' || node.left.type !== 'MemberExpression') return;
    const target = node.left;
    if (
      target.computed ||
      target.object.type !== 'Identifier' ||
      target.object.name !== 'window' ||
      target.property.type !== 'Identifier'
    ) {
      return;
    }
    found.add(target.property.name);
  });
  return found;
}

test('include() returns the file text unchanged', () => {
  const body = includeFunctionBody();
  assert.match(body, /createTemplateFromFile\([^)]*\)\.getRawContent\(\)/);
  assert.doesNotMatch(body, /\.getContent\(/);
  const html = rawPage();
  assert.equal(html.includes('<?'), false, 'an Apps Script include was not expanded');
  assert.match(readerScript(html).body, /oldVersion < 2/);
});

test('getContent() escaping of < makes the reader script fail to parse', () => {
  const html = assemble((_name, source) => escapeLikeGetContent(source));
  const body = readerScript(html).body;
  const at = body.indexOf('&lt;');
  assert.notEqual(at, -1, 'the reader script has no `<` for getContent() to escape');
  assert.throws(
    () => parseScript(body),
    (err) => err instanceof SyntaxError && /Unexpected token/.test(err.message),
  );
});

test('inline scripts are classic scripts document.write can insert', () => {
  const html = rawPage();
  const scripts = scriptsIn(html);
  assert.ok(scripts.length >= 2, 'expected the boot log script and the reader script');
  for (const script of scripts) {
    assert.doesNotMatch(
      script.attrs,
      /\btype\s*=\s*["']module["']/i,
      'HtmlService cannot insert <script type="module">',
    );
    if (/\bsrc\s*=/.test(script.attrs)) continue;
    assert.doesNotMatch(script.body, /<\/script/i, 'a script body closes its own script tag');
    assert.doesNotMatch(script.body, /<!--/, 'a classic script treats <!-- as an HTML comment');
    parseScript(script.body);
  }
});

test('reader functions stay inside the loader and do not replace window.bootLog', () => {
  const html = rawPage();
  const scripts = inlineScripts(html);
  const bootLogOwners = [];
  for (const script of scripts) {
    const ast = parseScript(script.body);
    const leaked = topLevelBindings(ast);
    assert.deepEqual(
      leaked,
      [],
      'a classic script installs top-level functions on window: ' + leaked.join(', '),
    );
    if (windowAssignments(ast).has('bootLog')) bootLogOwners.push(script);
  }

  assert.equal(bootLogOwners.length, 1, 'window.bootLog is assigned once, by the boot log script');
  assert.equal(bootLogOwners[0].body.includes('boot()'), false);

  const reader = parseScript(readerScript(html).body);
  assert.equal(reader.body.length, 1, 'the reader script should be one loader call');
  const statement = reader.body[0];
  assert.equal(statement.type, 'ExpressionStatement');
  assert.equal(statement.expression.type, 'CallExpression');
  assert.ok(
    statement.expression.callee.type === 'ArrowFunctionExpression' ||
      statement.expression.callee.type === 'FunctionExpression',
  );
});

test('a script error reports where it happened and an escaped <', () => {
  const boot = inlineScripts(rawPage()).find((script) => !script.body.includes('boot()'));
  assert.ok(boot, 'boot log script is missing');
  const members = new Set();
  const literals = new Set();
  walk(parseScript(boot.body), (node) => {
    if (
      node.type === 'MemberExpression' &&
      !node.computed &&
      node.object.type === 'Identifier' &&
      node.property.type === 'Identifier'
    ) {
      members.add(node.object.name + '.' + node.property.name);
    }
    if (node.type === 'Literal' && typeof node.value === 'string') literals.add(node.value);
  });
  for (const name of ['event.filename', 'event.lineno', 'event.colno']) {
    assert.ok(members.has(name), 'boot log does not read ' + name);
  }
  assert.ok(literals.has('&lt;'), 'boot log does not look for an escaped <');
});
