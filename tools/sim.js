// Dev harness for the webOS TV simulator.
//
// The simulator doesn't implement WAM's webOSUserScripts injection, so this
// starts it with a DevTools port and injects app/webOSUserScripts/userScript.js
// into every document of the app page via CDP, just like the TV does.
//
// Usage: node tools/sim.js [--app app] [--url https://www.youtube.com/tv]
//                          [--port 9222] [--ctl 9333] [--no-launch]
//                          [--service service | --no-service] [--quiet]
//                          [--no-inject]   control run without Brave Shields
//                          [--net]         log YouTube/ad requests
// Control endpoints (http://127.0.0.1:<ctl>):
//   /shot?file=out.png      screenshot of the app page
//   /eval?expr=...          evaluate an expression, returns JSON
//   /key?name=Enter|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Back
//   /nav?url=...            navigate the app page
//   /quit                   close the simulator
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
function opt(name, def) {
  const i = args.indexOf('--' + name);
  return i < 0 ? def : args[i + 1];
}
const appDir = path.resolve(opt('app', path.join(root, 'app')));
const startUrl = opt('url', 'https://www.youtube.com/tv');
const port = Number(opt('port', 9222));
const ctlPort = Number(opt('ctl', 9333));
const scriptPath = path.join(appDir, 'webOSUserScripts', 'userScript.js');

function findSimulator() {
  const kits = path.join(root, 'kits');
  const dir = fs.readdirSync(kits).filter((d) => d.startsWith('webOS_TV_')).sort().pop();
  if (!dir) throw new Error('no simulator in ' + kits);
  return path.join(kits, dir, dir + '.exe');
}

// Registers the JS service in the simulator's settings, as its "add service"
// UI does, so luna://com.brave.youtube.service calls work from the app.
function registerService(exe, serviceDir) {
  const version = (path.basename(exe).match(/webOS_TV_(\d+)_/) || [])[1];
  const file = path.join(process.env.APPDATA || '', 'webos-simulator', `webos-tv-simulator-${version}.json`);
  if (!version || !fs.existsSync(file)) {
    console.log('[sim] simulator settings not found; add ' + serviceDir + ' via its JS Service window');
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.internal = cfg.internal || {};
  const list = cfg.internal.jsServices = cfg.internal.jsServices || [];
  const entry = list.find((s) => path.resolve(s.dirPath) === serviceDir);
  if (entry && entry.isActive) return;
  fs.copyFileSync(file, file + '.brave-bak');
  if (entry) entry.isActive = true;
  else list.push({ dirPath: serviceDir, isActive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, '\t'));
  console.log('[sim] registered JS service ' + serviceDir);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

async function findAppTarget() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await getJson(`http://127.0.0.1:${port}/json/list`);
      // Simulator chrome (remote control, settings...) lives under renderer/main_window.
      const t = list.find((t) => t.type === 'page' && !t.url.includes('/renderer/main_window/') &&
        !t.url.startsWith('devtools://'));
      if (t) return t;
    } catch (_) { /* not up yet */ }
    await sleep(500);
  }
  throw new Error('app page target not found on port ' + port);
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    };
    this.ws.onclose = () => {
      console.log('[sim] devtools connection closed');
      process.exit(0);
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej }));
  }
}

const KEYS = {
  Enter: [13, 'Enter'], ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'],
  ArrowLeft: [37, 'ArrowLeft'], ArrowRight: [39, 'ArrowRight'], Back: [461, 'GoBack'],
  Escape: [27, 'Escape'],
};

async function main() {
  let child;
  if (!args.includes('--no-launch')) {
    const exe = findSimulator();
    if (!args.includes('--no-service')) registerService(exe, path.resolve(opt('service', path.join(root, 'service'))));
    console.log('[sim] launching ' + path.basename(exe) + ' with ' + appDir);
    child = spawn(exe, [appDir, '{}', `--remote-debugging-port=${port}`], {
      cwd: path.dirname(exe), stdio: 'ignore', detached: false,
    });
    child.on('exit', (code) => {
      console.log('[sim] simulator exited ' + code);
      process.exit(0);
    });
  }

  const target = await findAppTarget();
  console.log('[sim] app target: ' + target.url);
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  cdp.handlers.push((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => a.value !== undefined ? a.value : a.description).join(' ');
      if (!args.includes('--quiet') || text.includes('[brave')) console.log('[page:' + msg.params.type + '] ' + text);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      console.log('[page:exception] ' + (d.exception && d.exception.description || d.text));
    } else if (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId) {
      console.log('[sim] navigated ' + msg.params.frame.url);
    } else if (msg.method === 'Network.requestWillBeSent' && args.includes('--net') &&
        /youtube\.com|googleapis|doubleclick|googlesyndication|googleads|initplayback/.test(msg.params.request.url) &&
        !/\/s\/|\.(js|css|woff2?|png|jpg|webp)(\?|$)/.test(msg.params.request.url)) {
      console.log(`[req] ${msg.params.type} ${msg.params.request.method} ${msg.params.request.url.split('?')[0]}`);
    } else if (msg.method === 'Network.loadingFailed' && args.includes('--net')) {
      console.log(`[req] failed ${msg.params.errorText} ${msg.params.blockedReason || ''}`);
    } else if (msg.method === 'Network.responseReceived' && /\/youtubei\/|\/get_video_info/.test(msg.params.response.url)) {
      apiRequests.set(msg.params.requestId, msg.params.response.url);
    } else if (msg.method === 'Network.loadingFinished' && apiRequests.has(msg.params.requestId)) {
      // What YouTube's servers sent, before the userscript pruned it.
      const url = apiRequests.get(msg.params.requestId);
      apiRequests.delete(msg.params.requestId);
      cdp.send('Network.getResponseBody', { requestId: msg.params.requestId }).then((r) => {
        const body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString() : r.body;
        const ads = ['adPlacements', 'playerAds', 'adSlots', 'adSlotRenderer', 'tvMastheadRenderer']
          .filter((k) => body.includes('"' + k + '"'));
        console.log(`[net] ${new URL(url).pathname} ${body.length}B server ad fields: ${ads.join(',') || 'none'}`);
      }).catch(() => {});
    }
  });
  const apiRequests = new Map();
  await cdp.send('Network.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  if (args.includes('--no-inject')) {
    console.log('[sim] control run: userscript NOT injected');
  } else {
    const source = fs.readFileSync(scriptPath, 'utf8');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source });
    console.log('[sim] userscript registered (' + source.length + ' bytes)');
  }
  await cdp.send('Page.navigate', { url: startUrl });

  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      if (u.pathname === '/shot') {
        const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const file = path.resolve(u.searchParams.get('file') || 'shot.png');
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
        reply(200, { file });
      } else if (u.pathname === '/eval') {
        const r = await cdp.send('Runtime.evaluate', {
          expression: u.searchParams.get('expr'), returnByValue: true, awaitPromise: true, timeout: 10000,
        });
        reply(200, r.exceptionDetails ? { error: r.exceptionDetails } : { value: r.result.value });
      } else if (u.pathname === '/key') {
        const [code, key] = KEYS[u.searchParams.get('name')] || [];
        if (!code) return reply(400, { error: 'unknown key' });
        for (const type of ['rawKeyDown', 'keyUp']) {
          await cdp.send('Input.dispatchKeyEvent', {
            type, key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
          });
        }
        reply(200, { ok: true });
      } else if (u.pathname === '/nav') {
        await cdp.send('Page.navigate', { url: u.searchParams.get('url') });
        reply(200, { ok: true });
      } else if (u.pathname === '/quit') {
        reply(200, { ok: true });
        if (child) child.kill();
        process.exit(0);
      } else {
        reply(404, { error: 'unknown endpoint' });
      }
    } catch (e) {
      reply(500, { error: String(e && e.message || e) });
    }
  }).listen(ctlPort, '127.0.0.1', () => console.log('[sim] control on http://127.0.0.1:' + ctlPort));
}

main().catch((e) => {
  console.error('[sim] ' + e.message);
  process.exit(1);
});
