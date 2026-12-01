// Brave Shields engine: adblock-rust (wasm) loaded with Brave's default lists.
// Shared by the webOS service (Node 16) and the build tools (Node 22).
'use strict';
const fs = require('fs');
const path = require('path');
const { Engine, FilterSetBuilder } = require('./pkg/adblock_wasm.js');

const BUNDLED_LISTS = path.join(__dirname, 'lists');
// Bumped when the engine/list format changes, so stale caches are rebuilt.
const CACHE_VERSION = 1;

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
}

// Builds an engine from the lists in `dir` (manifest.json + *.txt + resources.json).
function buildEngine(dir = BUNDLED_LISTS) {
  const manifest = readManifest(dir);
  const builder = new FilterSetBuilder(false);
  for (const list of manifest.lists) {
    builder.addList(fs.readFileSync(path.join(dir, list.file), 'utf8'), list.permission);
  }
  const engine = builder.build();
  const resources = engine.useResources(fs.readFileSync(path.join(dir, 'resources.json'), 'utf8'));
  return { engine, manifest, resources };
}

// Loads the engine from a serialized cache when it matches `dir`'s manifest,
// otherwise builds it and refreshes the cache. Resources aren't part of the
// serialized engine, so they're always loaded from `dir`.
function loadEngine(dir = BUNDLED_LISTS, cacheFile = null) {
  const manifest = readManifest(dir);
  const stamp = CACHE_VERSION + ':' + manifest.fetched;
  if (cacheFile && fs.existsSync(cacheFile) && fs.existsSync(cacheFile + '.stamp') &&
      fs.readFileSync(cacheFile + '.stamp', 'utf8') === stamp) {
    try {
      const engine = Engine.fromSerialized(fs.readFileSync(cacheFile));
      const resources = engine.useResources(fs.readFileSync(path.join(dir, 'resources.json'), 'utf8'));
      return { engine, manifest, resources, fromCache: true };
    } catch (e) {
      // Fall through to a rebuild.
    }
  }
  const built = buildEngine(dir);
  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, built.engine.serialize());
    fs.writeFileSync(cacheFile + '.stamp', stamp);
  }
  return Object.assign(built, { fromCache: false });
}

// Monotonic filter version (YYYYMMDDhhmm of the list fetch), shared by the
// userscript and the service to decide which scriptlets are newer.
function listsVersion(manifest) {
  return Number(manifest.fetched.replace(/\D/g, '').slice(0, 12));
}

function check(engine, url, sourceUrl, type) {
  return JSON.parse(engine.check(url, sourceUrl, type));
}

function cosmetic(engine, url) {
  return JSON.parse(engine.cosmetic(url));
}

module.exports = { BUNDLED_LISTS, buildEngine, loadEngine, listsVersion, check, cosmetic };
