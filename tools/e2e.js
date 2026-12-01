// End-to-end check in the webOS simulator: launches the app via sim.js,
// enters YouTube as a guest, plays videos and reports whether any ad ran.
//
// An ad is detected when the <video> duration differs from the real video's
// length, or when YouTube's UI shows "Sponsored" (player or home masthead).
//
// Usage: node tools/e2e.js [--no-inject]     (--no-inject = control run)
'use strict';
const { spawn } = require('child_process');
const path = require('path');

const CTL = 'http://127.0.0.1:9333';
// Popular music videos that carry pre-rolls for guests; [id, real length s].
const VIDEOS = [['kJQP7kiw5Fk', 281], ['JGwWNGJdvx8', 263], ['RgKAFK5djSk', 237]];
const SAMPLE_SECONDS = 25;
const control = process.argv.includes('--no-inject');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ctl(p, q = {}) {
  const res = await fetch(CTL + p + '?' + new URLSearchParams(q), { signal: AbortSignal.timeout(15000) });
  const j = await res.json();
  return j.value !== undefined ? j.value : j;
}
const evaluate = (expr) => ctl('/eval', { expr }).catch(() => null);
const key = (name) => ctl('/key', { name });
const focused = () => evaluate("(document.activeElement && document.activeElement.textContent || '').trim().slice(0, 60)");

const PAGE_STATE = `(() => {
  const v = document.querySelector('video');
  const text = document.body ? document.body.innerText : '';
  return {
    hash: location.hash,
    duration: v && isFinite(v.duration) ? Math.round(v.duration) : null,
    t: v ? Math.round(v.currentTime) : null,
    paused: v ? v.paused : null,
    sponsored: /\\bSponsored\\b|\\bSponsorizat\\b|\\bAd \\d|\\bSkip\\b/.test(text),
    shields: window.__braveShields || null,
  };
})()`;

async function waitFor(fn, ms, step = 500) {
  for (let t = 0; t < ms; t += step) {
    const v = await fn();
    if (v) return v;
    await sleep(step);
  }
  return null;
}

const ON_SIGNIN = "/Watch as guest|Add account|Sign in with Google|Get started/.test(document.body ? document.body.innerText : '')";

// Gets past YouTube's landing / account picker by choosing "Watch as guest".
// YouTube then continues to the route that was requested (home or a video).
async function passAsGuest() {
  await waitFor(async () => (await evaluate('document.readyState')) === 'complete', 30000);
  await sleep(3000);
  for (let attempt = 0; attempt < 15; attempt++) {
    if (!(await evaluate(ON_SIGNIN))) return true;
    const f = (await focused()) || '';
    if (/Watch as guest|More options|Get started/.test(f)) {
      await key('Enter');
      await sleep(4000);
    } else {
      await key('ArrowDown');
      await sleep(800);
    }
  }
  return false;
}

async function playAndSample(id, realLength) {
  await evaluate(`location.hash = '#/watch?v=${id}'`);
  await sleep(2500);
  await passAsGuest();
  const seen = new Map();
  let sponsored = false;
  let last = null;
  for (let i = 0; i < SAMPLE_SECONDS; i++) {
    await sleep(1000);
    const s = await evaluate(PAGE_STATE);
    if (!s) continue;
    last = s;
    if (s.duration) seen.set(s.duration, (seen.get(s.duration) || 0) + 1);
    sponsored = sponsored || s.sponsored;
    // Keep playback going if YouTube paused (e.g. focus moved).
    if (s.paused && s.duration) await evaluate("document.querySelector('video').play().catch(()=>{})");
  }
  const durations = [...seen.keys()];
  const adDurations = durations.filter((d) => Math.abs(d - realLength) > 3);
  const ok = durations.some((d) => Math.abs(d - realLength) <= 3);
  return { id, realLength, durations, ad: adDurations.length > 0 || sponsored, sponsoredText: sponsored, played: ok, last };
}

async function main() {
  const simArgs = [path.join(__dirname, 'sim.js'), '--quiet'];
  if (control) simArgs.push('--no-inject');
  const sim = spawn(process.execPath, simArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
  sim.stdout.on('data', (d) => process.stdout.write(d.toString().split('\n').filter((l) => /brave-shields\] (active|ad )|exception/.test(l)).map((l) => l + '\n').join('')));
  const results = [];
  let masthead = null;
  try {
    await waitFor(() => fetch(CTL + '/eval?expr=1').then(() => true).catch(() => false), 60000);
    if (!(await passAsGuest())) throw new Error('could not reach the home screen as guest');
    await sleep(5000);
    masthead = await evaluate("/\\bSponsored\\b|\\bSponsorizat\\b/.test(document.body.innerText)");
    await ctl('/shot', { file: path.resolve(control ? 'e2e-control-home.png' : 'e2e-home.png') });
    for (const [id, len] of VIDEOS) {
      const r = await playAndSample(id, len);
      results.push(r);
      await ctl('/shot', { file: path.resolve(`e2e-${control ? 'control-' : ''}${id}.png`) });
      console.log(`${id}: durations ${JSON.stringify(r.durations)} (real ${len}s) played=${r.played} ad=${r.ad}` +
        (r.sponsoredText ? ' [Sponsored text]' : ''));
    }
  } finally {
    const shields = await evaluate('window.__braveShields');
    await ctl('/quit').catch(() => {});
    sim.kill();
    console.log(`\n${control ? 'CONTROL (no Shields)' : 'BRAVE SHIELDS'}: home masthead ad=${masthead}, ` +
      `videos with ads ${results.filter((r) => r.ad).length}/${results.length}, played ${results.filter((r) => r.played).length}/${results.length}`);
    if (shields) console.log('shields stats ' + JSON.stringify(shields));
  }
  if (!control && (masthead || results.some((r) => r.ad || !r.played))) process.exitCode = 1;
}

main().catch((e) => {
  console.error('e2e failed: ' + e.message);
  process.exit(1);
});
