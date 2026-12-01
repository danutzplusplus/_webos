// Transport-independent service API (luna methods in index.js, plain calls in
// tests). Owns the adblock-rust engine and keeps its filter lists fresh.
'use strict';
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { BUNDLED_LISTS, loadEngine, listsVersion, check, cosmetic } = require('./engine');

const UPDATE_AFTER_MS = 3 * 24 * 3600 * 1000;
const MAX_LIST_BYTES = 16 * 1024 * 1024;

// First writable location for downloaded lists and the engine cache.
function pickDataDir() {
  const candidates = [process.env.BRAVE_SHIELDS_DATA, path.join(__dirname, 'data'),
    path.join(os.tmpdir(), 'com.brave.youtube.service')].filter(Boolean);
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return dir;
    } catch (e) { /* try next */ }
  }
  return null;
}

const dataDir = pickDataDir();
const updatedLists = dataDir && path.join(dataDir, 'lists');
let state = null;
let updating = null;

function activeListsDir() {
  if (updatedLists && fs.existsSync(path.join(updatedLists, 'manifest.json'))) {
    const bundled = JSON.parse(fs.readFileSync(path.join(BUNDLED_LISTS, 'manifest.json'), 'utf8'));
    const updated = JSON.parse(fs.readFileSync(path.join(updatedLists, 'manifest.json'), 'utf8'));
    // A newer app build ships newer lists than an old download.
    if (listsVersion(updated) > listsVersion(bundled)) return updatedLists;
  }
  return BUNDLED_LISTS;
}

function engineState() {
  if (!state) {
    const dir = activeListsDir();
    const t = Date.now();
    const cacheFile = dataDir ? path.join(dataDir, 'engine.dat') : null;
    const loaded = loadEngine(dir, cacheFile);
    state = Object.assign(loaded, {
      dir,
      version: listsVersion(loaded.manifest),
      loadMs: Date.now() - t,
      scripts: new Map(),
    });
  }
  return state;
}

function siteResources(url) {
  const s = engineState();
  const key = new URL(url).hostname + new URL(url).pathname;
  if (!s.scripts.has(key)) {
    const c = cosmetic(s.engine, url);
    s.scripts.set(key, {
      script: c.injected_script,
      css: c.hide_selectors.length ? c.hide_selectors.join(',\n') + ' { display: none !important; }' : '',
    });
  }
  return s.scripts.get(key);
}

function download(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 30000, headers: { 'user-agent': 'brave-webos-shields' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_LIST_BYTES) req.destroy(new Error('list too large: ' + url));
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout: ' + url)));
    req.on('error', reject);
  });
}

// Downloads every list named in the bundled manifest into a staging dir,
// verifies the resulting engine still produces YouTube ad scriptlets, then
// swaps it in. Resources (scriptlet code) stay those bundled with the app.
async function refreshLists() {
  if (!dataDir) throw new Error('no writable data directory');
  const manifest = JSON.parse(fs.readFileSync(path.join(BUNDLED_LISTS, 'manifest.json'), 'utf8'));
  const staging = path.join(dataDir, 'lists.staging');
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  for (const list of manifest.lists) {
    let text;
    try {
      text = await download(list.url);
    } catch (e) {
      // Keep going with the last good copy of this list.
      const prev = fs.existsSync(path.join(activeListsDir(), list.file)) ? activeListsDir() : BUNDLED_LISTS;
      text = fs.readFileSync(path.join(prev, list.file), 'utf8');
    }
    fs.writeFileSync(path.join(staging, list.file), text);
  }
  fs.copyFileSync(path.join(BUNDLED_LISTS, 'resources.json'), path.join(staging, 'resources.json'));
  const fresh = Object.assign({}, manifest, { fetched: new Date().toISOString() });
  fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(fresh, null, 2));

  const candidate = loadEngine(staging, null);
  const yt = cosmetic(candidate.engine, 'https://www.youtube.com/tv');
  if (!/adPlacements/.test(yt.injected_script)) throw new Error('updated lists lost YouTube ad rules; keeping current lists');

  fs.rmSync(updatedLists, { recursive: true, force: true });
  fs.renameSync(staging, updatedLists);
  fs.rmSync(path.join(dataDir, 'engine.dat'), { force: true });
  state = null;
  return engineState().version;
}

function maybeUpdate() {
  if (updating || !dataDir) return;
  const s = engineState();
  if (Date.now() - Date.parse(s.manifest.fetched) < UPDATE_AFTER_MS) return;
  updating = refreshLists()
    .catch((e) => console.error('list update failed: ' + e.message))
    .then(() => { updating = null; });
}

const api = {
  // Scriptlets + CSS for a page. `have` is the caller's filter version; the
  // (large) script is only sent when ours is newer.
  async getResources({ url, have = 0 }) {
    if (!url) throw new Error('url is required');
    const s = engineState();
    maybeUpdate();
    if (s.version <= have) return { version: s.version };
    return Object.assign({ version: s.version }, siteResources(url));
  },

  async check({ url, sourceUrl, type = 'other' }) {
    if (!url || !sourceUrl) throw new Error('url and sourceUrl are required');
    return check(engineState().engine, url, sourceUrl, type);
  },

  async status() {
    const s = engineState();
    return {
      version: s.version,
      fetched: s.manifest.fetched,
      lists: s.manifest.lists.length,
      resources: s.resources,
      source: s.dir === BUNDLED_LISTS ? 'bundled' : 'updated',
      fromCache: s.fromCache,
      loadMs: s.loadMs,
      dataDir,
      updating: !!updating,
      node: process.version,
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
    };
  },

  async updateLists({ force = false }) {
    if (force && !updating) {
      updating = refreshLists().finally(() => { updating = null; });
    } else {
      maybeUpdate();
    }
    if (updating) await updating;
    return api.status();
  },
};

module.exports = api;
