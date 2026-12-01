// Downloads Brave Shields' default filter lists and assembles the scriptlet /
// redirect resources the same way Brave's component packager does
// (brave-core-crx-packager lib/adBlockRustUtils.js):
//   - lists: entries of brave/adblock-resources filter_lists/list_catalog.json
//   - resources: uBO web_accessible_resources + Brave resources.json + uBO
//     builtin scriptlets, read statically from a uBO checkout (no uBO code is
//     executed; see ubo-resources.js).
// Output goes to service/lists/ (bundled snapshot used by the service and the
// userscript generator).
//
// Usage: node tools/fetch-lists.js        (Node >= 20)
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { redirectResources, scriptletResources } = require('./ubo-resources');

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'service', 'lists');
const uboDir = path.join(root, '.cache', 'uBlock');

const CATALOG_URL = 'https://raw.githubusercontent.com/brave/adblock-resources/master/filter_lists/list_catalog.json';
const BRAVE_RESOURCES_URL = 'https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json';
// Brave desktop's always-on lists: default ads, default privacy, first party.
const CATALOG_UUIDS = ['default', '4D715457-307C-4383-8873-73A2FD263F71', 'E99CBD02-FFD1-4651-9BDD-6A9ED7B87819'];
// Mobile/iOS-only sources inside those entries.
const SKIP_SOURCES = /brave-(android|ios)-specific\.txt$/;

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

function slug(url) {
  const u = new URL(url);
  const host = u.hostname.replace(/^(raw\.githubusercontent\.com|secure\.|www\.)/, '').split('.')[0];
  return ((host ? host + '-' : '') + path.basename(u.pathname, '.txt')).replace(/[^a-z0-9-]+/gi, '-').toLowerCase();
}

function syncUbo() {
  if (fs.existsSync(path.join(uboDir, '.git'))) {
    execFileSync('git', ['-C', uboDir, 'pull', '-q', '--depth', '1'], { stdio: 'inherit' });
  } else {
    fs.mkdirSync(path.dirname(uboDir), { recursive: true });
    execFileSync('git', ['clone', '-q', '--depth', '1', 'https://github.com/gorhill/uBlock.git', uboDir], { stdio: 'inherit' });
  }
  return execFileSync('git', ['-C', uboDir, 'rev-parse', '--short', 'HEAD']).toString().trim();
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const catalog = JSON.parse(await download(CATALOG_URL));
  const lists = [];
  for (const uuid of CATALOG_UUIDS) {
    const entry = catalog.find((e) => e.uuid === uuid);
    if (!entry) throw new Error('catalog entry missing: ' + uuid);
    for (const src of entry.sources) {
      if (SKIP_SOURCES.test(src.url)) continue;
      let file = slug(src.url) + '.txt';
      // Same basename from different folders (e.g. brave-unbreak.txt).
      if (lists.some((l) => l.file === file)) file = path.basename(path.dirname(new URL(src.url).pathname)) + '-' + file;
      const text = await download(src.url);
      fs.writeFileSync(path.join(outDir, file), text);
      lists.push({ file, url: src.url, title: src.title, permission: entry.permission_mask || 0 });
      console.log(`  ${file.padEnd(40)} ${(text.length / 1024).toFixed(0).padStart(6)} KiB  ${entry.title}`);
    }
  }

  const uboRev = syncUbo();
  const resources = [
    ...redirectResources(uboDir),
    ...JSON.parse(await download(BRAVE_RESOURCES_URL)),
    ...scriptletResources(uboDir),
  ];
  fs.writeFileSync(path.join(outDir, 'resources.json'), JSON.stringify(resources));
  console.log(`  resources.json: ${resources.length} resources (uBO ${uboRev} + Brave)`);

  const manifest = { fetched: new Date().toISOString(), ubo: uboRev, lists };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`wrote ${lists.length} lists to ${outDir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
