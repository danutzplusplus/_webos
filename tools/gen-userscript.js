// Generates app/webOSUserScripts/userScript.js from app-src/userScript.template.js,
// baking in what Brave's adblock-rust engine (bundled lists) produces for YouTube.
//
// Usage: node tools/gen-userscript.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { buildEngine, check, cosmetic, listsVersion } = require('../service/engine');

const root = path.join(__dirname, '..');
const template = path.join(root, 'app-src', 'userScript.template.js');
const out = path.join(root, 'app', 'webOSUserScripts', 'userScript.js');
const SERVICE_ID = 'com.brave.youtube.service';

// Host key -> URL whose cosmetic resources are baked for that host.
const HOSTS = { 'youtube.com': 'https://www.youtube.com/tv' };

// Request patterns the in-page safety net blocks. Each must be blocked by
// Brave's engine for its sample, so the userscript never blocks more than
// Brave would.
const BLOCK = [
  ['^https?://[^/]*doubleclick\\.net/', 'https://googleads.g.doubleclick.net/pagead/id'],
  ['^https?://[^/]*googlesyndication\\.com/', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'],
  ['^https?://[^/]*googleadservices\\.com/', 'https://www.googleadservices.com/pagead/conversion/1/'],
  ['^https?://(www\\.)?youtube\\.com/pagead/', 'https://www.youtube.com/pagead/adview?ai=x'],
  ['^https?://(www\\.)?youtube\\.com/api/stats/ads', 'https://www.youtube.com/api/stats/ads?ver=2'],
];
// Must never match: YouTube needs these to work.
const MUST_ALLOW = [
  'https://www.youtube.com/youtubei/v1/player?key=x',
  'https://www.youtube.com/youtubei/v1/browse?key=x',
  'https://www.youtube.com/youtubei/v1/next?key=x',
  'https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1',
  'https://www.youtube.com/s/player/abc/player_ias.vflset/en_US/base.js',
  'https://i.ytimg.com/vi/x/hqdefault.jpg',
];

function main() {
  const { engine, manifest } = buildEngine();
  const version = listsVersion(manifest);

  for (const [pattern, sample] of BLOCK) {
    const r = check(engine, sample, 'https://www.youtube.com/tv', 'xmlhttprequest');
    assert(r.block, `engine does not block ${sample}; drop or fix pattern ${pattern}`);
    assert(new RegExp(pattern).test(sample), `pattern ${pattern} does not match ${sample}`);
  }
  for (const url of MUST_ALLOW) {
    assert(!BLOCK.some(([p]) => new RegExp(p).test(url)), 'block pattern matches required URL ' + url);
    assert(!check(engine, url, 'https://www.youtube.com/tv', 'xmlhttprequest').block, 'engine blocks ' + url);
  }

  const hosts = {};
  const baked = [];
  for (const [key, url] of Object.entries(HOSTS)) {
    const c = cosmetic(engine, url);
    assert(/adPlacements/.test(c.injected_script), 'no YouTube ad scriptlets for ' + url);
    const css = c.hide_selectors.length ? c.hide_selectors.join(',\n') + ' { display: none !important; }' : '';
    hosts[key] = { css };
    baked.push(`${JSON.stringify(key)}: function () {\n${c.injected_script}\n}`);
    console.log(`  ${key}: ${c.injected_script.length} chars of scriptlets, ${c.hide_selectors.length} hide selectors`);
  }

  const config = { version, service: SERVICE_ID, block: BLOCK.map(([p]) => p), hosts };
  // Function replacers: the scriptlet code contains `$` sequences.
  const src = fs.readFileSync(template, 'utf8')
    .replace('/*@CONFIG@*/{}', () => JSON.stringify(config, null, 2).replace(/\n/g, '\n  '))
    .replace('/*@BAKED@*/{}', () => '{\n' + baked.join(',\n') + '\n  }');
  // Syntax check only; it runs in the TV page, not here.
  new (require('vm').Script)(src, { filename: 'userScript.js' });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, src);
  console.log(`wrote ${path.relative(root, out)} (${(src.length / 1024).toFixed(0)} KiB, filters ${version})`);
}

main();
