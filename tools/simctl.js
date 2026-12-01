// CLI for the sim.js control port.
// Usage: node tools/simctl.js eval "<expr>" | shot <file.png> | key <Name> [n] | nav <url> | state | quit
'use strict';
const path = require('path');
const [cmd, a, b] = process.argv.slice(2);
const base = 'http://127.0.0.1:' + (process.env.SIM_CTL || 9333);

const STATE = `(() => {
  const v = document.querySelector('video');
  return {
    hash: location.hash,
    shields: window.__braveShields,
    video: v && { t: +v.currentTime.toFixed(1), d: v.duration, paused: v.paused, muted: v.muted, ready: v.readyState },
    focused: document.activeElement && (document.activeElement.tagName + ' ' + (document.activeElement.textContent || '').trim().slice(0, 60)),
  };
})()`;

async function call(p, q) {
  const res = await fetch(base + p + '?' + new URLSearchParams(q), { signal: AbortSignal.timeout(15000) });
  return res.json();
}

(async () => {
  let r;
  if (cmd === 'eval') r = await call('/eval', { expr: a });
  else if (cmd === 'state') r = await call('/eval', { expr: STATE });
  else if (cmd === 'shot') r = await call('/shot', { file: path.resolve(a || 'shot.png') });
  else if (cmd === 'nav') r = await call('/nav', { url: a });
  else if (cmd === 'quit') r = await call('/quit', {});
  else if (cmd === 'key') {
    for (let i = 0; i < Number(b || 1); i++) r = await call('/key', { name: a });
  } else throw new Error('unknown command ' + cmd);
  console.log(JSON.stringify(r.value !== undefined ? r.value : r));
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
