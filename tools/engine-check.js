// Sanity checks for the wasm engine + bundled lists. Runs on Node 16 (the TV's
// service runtime) as part of the build.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { loadEngine, check, cosmetic } = require('../service/engine');

let t = Date.now();
const cache = path.join(os.tmpdir(), 'brave-webos-engine-check.dat');
// Start cold so the first load measures a real build.
fs.rmSync(cache + '.stamp', { force: true });
const { engine, manifest, resources } = loadEngine(undefined, cache);
console.log(`engine built in ${Date.now() - t} ms: ${manifest.lists.length} lists, ${resources} resources (node ${process.version})`);
t = Date.now();
const again = loadEngine(undefined, cache);
assert(again.fromCache, 'cache should be used on second load');
console.log(`engine restored from cache in ${Date.now() - t} ms`);

const yt = 'https://www.youtube.com/tv';
const cases = [
  ['https://googleads.g.doubleclick.net/pagead/id', yt, 'xmlhttprequest', true],
  ['https://www.youtube.com/pagead/adview?ai=x', yt, 'xmlhttprequest', true],
  ['https://www.youtube.com/api/stats/ads?ver=2', yt, 'image', true],
  ['https://www.youtube.com/youtubei/v1/player?key=x', yt, 'xmlhttprequest', false],
  ['https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1', yt, 'media', false],
];
for (const [url, src, type, expect] of cases) {
  const r = check(engine, url, src, type);
  console.log(`  ${r.block ? 'BLOCK' : 'allow'}  ${url}`);
  assert.strictEqual(r.block, expect, url);
}

for (const url of [yt, 'https://www.youtube.com/watch?v=x', 'https://m.youtube.com/']) {
  const c = cosmetic(engine, url);
  const prunes = (c.injected_script.match(/adPlacements|playerAds|adSlots/g) || []).length;
  console.log(`  ${url}: script ${c.injected_script.length} chars, ${prunes} ad-key refs, ${c.hide_selectors.length} selectors`);
  assert(prunes > 0, 'expected YouTube ad pruning scriptlets for ' + url);
}
console.log('engine check passed');
