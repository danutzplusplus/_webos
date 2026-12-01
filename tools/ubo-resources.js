// Reads uBlock Origin's scriptlets and redirect resources from a uBO checkout
// *statically* (no downloaded code is executed) and converts them to
// adblock-rust Resource objects, matching brave-core-crx-packager's output.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MIME_BY_EXT = {
  css: 'text/css', gif: 'image/gif', html: 'text/html', js: 'application/javascript',
  json: 'application/json', mp3: 'audio/mp3', mp4: 'video/mp4', png: 'image/png',
  txt: 'text/plain', xml: 'text/xml',
};

// Index just past the JS construct starting at `i` (string, template, comment
// or regex), or -1 if `i` doesn't start one. `prev` is the last significant
// character, used to tell a regex literal from division.
function skipLiteral(src, i, prev) {
  const c = src[i];
  const n = src[i + 1];
  if (c === '/' && n === '/') {
    const e = src.indexOf('\n', i);
    return e < 0 ? src.length : e;
  }
  if (c === '/' && n === '*') return src.indexOf('*/', i + 2) + 2;
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === c) return j + 1;
    }
  }
  if (c === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === '`') return j + 1;
      else if (src[j] === '$' && src[j + 1] === '{') j = matchBrace(src, j + 1) - 1;
    }
  }
  if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of)$/.test(src.slice(Math.max(0, i - 7), i).trimEnd()))) {
    let inClass = false;
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === '[') inClass = true;
      else if (src[j] === ']') inClass = false;
      else if (src[j] === '/' && !inClass) {
        while (/[a-z]/i.test(src[j + 1])) j++;
        return j + 1;
      } else if (src[j] === '\n') break;
    }
  }
  return -1;
}

// Given the index of an opening brace/paren/bracket, returns the index just
// past its matching close.
function matchBrace(src, open) {
  let depth = 0;
  let prev = '';
  for (let i = open; i < src.length; i++) {
    const end = skipLiteral(src, i, prev);
    if (end > 0) {
      i = end - 1;
      prev = src[i];
      continue;
    }
    const c = src[i];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') {
      if (--depth === 0) return i + 1;
    }
    if (!/\s/.test(c)) prev = c;
  }
  throw new Error('unbalanced brace at ' + open);
}

// Top-level `function name(...) {...}` and `class Name {...}` declarations.
function functionDecls(src) {
  const out = new Map();
  const re = /^(export\s+)?(?:(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|class\s+([A-Za-z_$][\w$]*)[^{]*\{)/gm;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].length - 1;
    const bodyOpen = m[3] ? open : src.indexOf('{', matchBrace(src, open));
    const end = matchBrace(src, bodyOpen);
    m[2] = m[2] || m[3];
    out.set(m[2], src.slice(m.index + (m[1] ? m[1].length : 0), end));
    re.lastIndex = end;
  }
  return out;
}

// Object literal fields we care about: name, fn, aliases, dependencies,
// requiresTrust, world.
function parseDetails(obj) {
  const str = (re) => {
    const m = obj.match(re);
    return m ? m[1] : undefined;
  };
  const list = (key) => {
    const m = obj.match(new RegExp(key + '\\s*:\\s*\\['));
    if (!m) return [];
    const inner = obj.slice(m.index + m[0].length, matchBrace(obj, m.index + m[0].length - 1) - 1);
    return inner.split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  };
  return {
    name: str(/\bname\s*:\s*['"]([^'"]+)['"]/),
    fn: str(/\bfn\s*:\s*([A-Za-z_$][\w$]*)/),
    aliases: list('aliases'),
    dependencies: list('dependencies'),
    requiresTrust: /\brequiresTrust\s*:\s*true/.test(obj),
    world: str(/\bworld\s*:\s*['"]([^'"]+)['"]/),
  };
}

function scriptletResources(uboDir) {
  const dir = path.join(uboDir, 'src', 'js', 'resources');
  const fns = new Map();
  const regs = [];
  // Scriptlet modules plus anything they import (helpers live in src/js too).
  const queue = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));
  const seen = new Set(queue);
  for (let q = 0; q < queue.length; q++) {
    const file = queue[q];
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/^import\s[^;]*?from\s+['"](\.\.?\/[^'"]+)['"]/gm)) {
      const dep = path.resolve(path.dirname(file), m[1]);
      if (!seen.has(dep)) {
        seen.add(dep);
        queue.push(dep);
      }
    }
    for (const [k, v] of functionDecls(src)) if (!fns.has(k)) fns.set(k, v);
    if (path.dirname(file) !== dir) continue;
    const re = /^(?:registerScriptlet\(\s*([A-Za-z_$][\w$]*)\s*,\s*|builtinScriptlets\.push\(\s*)\{/gm;
    let m;
    while ((m = re.exec(src))) {
      const open = m.index + m[0].length - 1;
      const details = parseDetails(src.slice(open, matchBrace(src, open)));
      if (m[1]) details.fn = m[1];
      regs.push(details);
    }
  }
  // Dependencies may be function identifiers; map them to registered names.
  const nameByFn = new Map(regs.map((r) => [r.fn, r.name]));
  const resources = [];
  for (const r of regs) {
    const source = fns.get(r.fn);
    if (!r.name || !source) throw new Error(`cannot resolve scriptlet ${r.name} (fn ${r.fn})`);
    new vm.Script('(' + source + ')', { filename: r.name }); // syntax check only
    const deps = r.dependencies.map((d) => (nameByFn.has(d) ? nameByFn.get(d) : d));
    for (const d of deps) {
      if (!regs.some((x) => x.name === d)) throw new Error(`${r.name}: unknown dependency ${d}`);
    }
    resources.push({
      name: r.name,
      aliases: r.aliases,
      kind: { mime: 'application/javascript' },
      content: Buffer.from(source).toString('base64'),
      dependencies: deps,
    });
  }
  return resources;
}

// Port of adblock-rust's resource_assembler::read_redirectable_resource_mapping.
function redirectResources(uboDir) {
  const src = fs.readFileSync(path.join(uboDir, 'src', 'js', 'redirect-resources.js'), 'utf8');
  const DECL = 'export default new Map([';
  const lines = src.split(/\r?\n/);
  const start = lines.indexOf(DECL);
  if (start < 0) throw new Error('redirect map declaration not found');
  let map = '';
  for (const line of lines.slice(start)) {
    if (/^\s*\]\s*\)/.test(line)) break;
    const i = line.indexOf('//');
    map += (i >= 0 ? line.slice(0, i) : line).replace(/\s*\/\*[^'"]*\*\/\s*$/, '');
  }
  map = (map + ']').slice(DECL.length - 1).replace(/'/g, '"').replace(/\s+/g, '')
    .replace(/,([\],}])/g, '$1')
    .replace(/([{,])([a-zA-Z][a-zA-Z0-9_]*):/g, '$1"$2":');
  const war = path.join(uboDir, 'src', 'web_accessible_resources');
  const out = [];
  for (const [name, props] of JSON.parse(map)) {
    // Parameterized entries are scriptlets; google-ima-dai.js is excluded by Brave.
    if (props.params || name === 'google-ima-dai.js') continue;
    const mime = MIME_BY_EXT[path.extname(name).slice(1)] || 'application/octet-stream';
    let buf = fs.readFileSync(path.join(war, name));
    if (/javascript|html|plain/.test(mime)) buf = Buffer.from(buf.toString('utf8').replace(/\r/g, ''));
    out.push({ name, aliases: props.alias ? [].concat(props.alias) : [], kind: { mime }, content: buf.toString('base64') });
  }
  return out;
}

module.exports = { scriptletResources, redirectResources };
