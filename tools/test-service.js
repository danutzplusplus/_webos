// Exercises service/api.js directly (no luna bus). Run on Node 16 to match
// the TV: node16 tools/test-service.js
'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
process.env.BRAVE_SHIELDS_DATA = path.join(os.tmpdir(), 'brave-webos-service-test');
require('fs').rmSync(process.env.BRAVE_SHIELDS_DATA, { recursive: true, force: true });
const api = require('../service/api');

(async () => {
  const st = await api.status();
  console.log('status', JSON.stringify(st));
  const r = await api.getResources({ url: 'https://www.youtube.com/tv' });
  assert(r.version === st.version && /adPlacements/.test(r.script), 'getResources missing scriptlets');
  const same = await api.getResources({ url: 'https://www.youtube.com/tv', have: r.version });
  assert(!same.script, 'script should be omitted when caller is up to date');
  const c = await api.check({ url: 'https://googleads.g.doubleclick.net/pagead/id', sourceUrl: 'https://www.youtube.com/tv', type: 'xmlhttprequest' });
  assert(c.block, 'doubleclick not blocked');
  if (process.argv.includes('--update')) {
    const u = await api.updateLists({ force: true });
    console.log('updated', JSON.stringify(u));
    assert(u.source === 'updated' && u.version > st.version);
  }
  console.log('service test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
