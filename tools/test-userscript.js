// Runs the generated userscript in a sandbox with a stub DOM and checks that
// ad fields are pruned from YouTube player/browse responses (both by Brave's
// scriptlets and the TV safety net) and that ad requests are blocked.
//
// Usage: node tools/test-userscript.js       (Node >= 18 for fetch/Response)
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const script = fs.readFileSync(path.join(__dirname, '..', 'app', 'webOSUserScripts', 'userScript.js'), 'utf8');

function sandbox(href) {
  const url = new URL(href);
  const noop = () => {};
  const element = () => ({ style: {}, setAttribute: noop, appendChild: noop, remove: noop });
  const opened = [];
  class XMLHttpRequest {
    open(method, u) { opened.push([method, u]); }
  }
  const ctx = {
    console: { log: noop, info: noop, warn: noop, error: noop, debug: noop },
    location: { href, hostname: url.hostname, origin: url.origin, pathname: url.pathname },
    document: {
      readyState: 'loading', addEventListener: noop, querySelector: () => null, querySelectorAll: () => [],
      createElement: element, head: element(), documentElement: element(),
      location: { hostname: url.hostname, href },
    },
    navigator: { userAgent: 'Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/120', sendBeacon: () => true },
    localStorage: { getItem: () => null, setItem: noop },
    setTimeout: noop, setInterval: noop, clearTimeout: noop, clearInterval: noop,
    XMLHttpRequest, Response, Request, Headers, URL, Promise,
    fetch: async () => new Response('{}'),
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  return { ctx, opened };
}

async function main() {
  const { ctx, opened } = sandbox('https://www.youtube.com/tv');
  vm.runInContext(script, ctx, { filename: 'userScript.js' });
  const stats = ctx.__braveShields;
  assert(stats, 'userscript did not initialise');
  assert(/built-in/.test(stats.scriptlets), 'baked scriptlets not used: ' + stats.scriptlets);

  // /youtubei/v1/player response as seen by the TV client.
  const player = JSON.stringify({
    playabilityStatus: { status: 'OK' },
    streamingData: { adaptiveFormats: [{ itag: 248 }] },
    adPlacements: [{ adPlacementRenderer: { config: {} } }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adSlots: [{ adSlotRenderer: {} }],
    videoDetails: { videoId: 'abc', title: 'test' },
  });
  const parsed = vm.runInContext(`JSON.parse(${JSON.stringify(player)})`, ctx);
  assert.strictEqual(parsed.adPlacements, undefined, 'adPlacements not pruned');
  assert.strictEqual(parsed.playerAds, undefined, 'playerAds not pruned');
  assert.strictEqual(parsed.adSlots, undefined, 'adSlots not pruned');
  assert.strictEqual(parsed.videoDetails.videoId, 'abc', 'video details lost');
  assert.strictEqual(parsed.streamingData.adaptiveFormats.length, 1, 'streams lost');

  // Browse response with a masthead ad and an ad slot among the shelf items.
  const browse = JSON.stringify({
    contents: { tvBrowseRenderer: { content: { items: [
      { tvMastheadRenderer: { title: 'ad' } },
      { tileRenderer: { contentId: 'v1' } },
      { adSlotRenderer: { id: 'x' } },
      { tileRenderer: { contentId: 'v2' } },
    ] } } },
  });
  const b = vm.runInContext(`JSON.parse(${JSON.stringify(browse)})`, ctx);
  const items = b.contents.tvBrowseRenderer.content.items;
  assert.deepStrictEqual(Array.from(items, (i) => Object.keys(i)[0]), ['tileRenderer', 'tileRenderer'], 'browse ads not pruned');

  // Response.json() path (fetch-based clients).
  const viaFetch = await vm.runInContext(`new Response(${JSON.stringify(player)}).json()`, ctx);
  assert.strictEqual(viaFetch.adPlacements, undefined, 'Response.json not pruned');

  // Request blocking.
  const blocked = await vm.runInContext(`fetch('https://googleads.g.doubleclick.net/pagead/id')`, ctx);
  assert.strictEqual(blocked.status, 204, 'doubleclick fetch not blocked');
  vm.runInContext(`new XMLHttpRequest().open('POST', 'https://www.youtube.com/api/stats/ads?ver=2')`, ctx);
  vm.runInContext(`new XMLHttpRequest().open('POST', 'https://www.youtube.com/youtubei/v1/player?key=x')`, ctx);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(opened)), [['GET', 'data:text/plain,'], ['POST', 'https://www.youtube.com/youtubei/v1/player?key=x']]);

  // Non-YouTube pages (e.g. Google sign-in) are left alone.
  const other = sandbox('https://accounts.google.com/signin');
  vm.runInContext(script, other.ctx);
  assert.strictEqual(other.ctx.__braveShields.scriptlets, 'none');

  console.log('userscript test passed:', JSON.stringify(ctx.__braveShields));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
