import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PORTABLE_ZIP_PATH = path.join(ROOT_DIR, 'release', 'Signal-Breaker-SG4-Portable-v3.0.zip');
const PORTABLE_STAGE_SPRITES_DIR = path.join(
  ROOT_DIR,
  'release',
  'Signal-Breaker-SG4-Portable',
  'app',
  'assets',
  'audio',
  'sprites',
);

const EXPECTED_BANK_ITEMS = 2150;
const EXPECTED_TIERS = { Bridge: 650, P0: 500, P1: 600, P2: 400 };
const EXPECTED_SPRITES = [
  'bridge-01.mp3',
  'bridge-02.mp3',
  'bridge-03.mp3',
  'bridge-04.mp3',
  'bridge-05.mp3',
  'bridge-06.mp3',
  'bridge-07.mp3',
  'p0-01.mp3',
  'p0-02.mp3',
  'p0-03.mp3',
  'p0-04.mp3',
  'p0-05.mp3',
  'p1-01.mp3',
  'p1-02.mp3',
  'p1-03.mp3',
  'p1-04.mp3',
  'p1-05.mp3',
  'p1-06.mp3',
  'p2-01.mp3',
  'p2-02.mp3',
  'p2-03.mp3',
  'p2-04.mp3',
];
const MAX_DIST_FILES = 38;
const MAX_DIST_BYTES = 20 * 1024 * 1024;
const MAX_STATE_BYTES = 4096;

// Matches OpenGame's raw URL regex in game-projects.ts:L231 (no comment stripping)
const EXTERNAL_URL_RE = /(?:[a-z][a-z0-9+.-]*:\/\/|(?<=["'`(=])\/\/)[^\s"'<>`\\)]+/gi;
const XML_NAMESPACES = new Set([
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/1998/Math/MathML',
  'http://www.w3.org/XML/1998/namespace',
  'http://www.w3.org/2000/xmlns/',
]);

function parseArgs(argv) {
  let screenshotsDir = null;
  let port = Number(process.env.QA_PORT || 4175);
  let portablePort = Number(process.env.QA_PORTABLE_PORT || 4181);
  let skipPortable = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--screenshots-dir' && argv[i + 1]) {
      screenshotsDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--port' && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (argv[i] === '--portable-port' && argv[i + 1]) {
      portablePort = Number(argv[++i]);
    } else if (argv[i] === '--skip-portable') {
      skipPortable = true;
    }
  }
  return { screenshotsDir, port, portablePort, skipPortable };
}

function findBrowserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.MOTION_BROWSER_PATH,
    path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('No local Chrome/Edge executable found. Set CHROME_PATH.');
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function auditDistBundle() {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('dist/index.html missing. Run `npm.cmd run build` first.');
  }
  const files = walkFiles(DIST_DIR);
  const totalBytes = files.reduce((acc, f) => acc + fs.statSync(f).size, 0);
  const urlViolations = [];

  for (const file of files) {
    if (!/\.(html|js|mjs|css|json)$/i.test(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    for (const match of raw.matchAll(EXTERNAL_URL_RE)) {
      if (XML_NAMESPACES.has(match[0])) continue;
      urlViolations.push(`${path.relative(ROOT_DIR, file)}: ${match[0]}`);
    }
  }

  if (files.length > MAX_DIST_FILES) {
    throw new Error(`dist file count ${files.length} exceeds limit (<=${MAX_DIST_FILES})`);
  }
  if (totalBytes >= MAX_DIST_BYTES) {
    throw new Error(`dist total size ${totalBytes} exceeds limit (<${MAX_DIST_BYTES})`);
  }
  if (urlViolations.length > 0) {
    throw new Error(`Disallowed external URLs in dist/: ${urlViolations.join('; ')}`);
  }

  const distSpritesDir = path.join(DIST_DIR, 'assets', 'audio', 'sprites');
  for (const sprite of EXPECTED_SPRITES) {
    const p = path.join(distSpritesDir, sprite);
    if (!fs.existsSync(p) || fs.statSync(p).size < 10000) {
      throw new Error(`Missing or invalid MP3 sprite in dist/: ${p}`);
    }
    if (fs.existsSync(PORTABLE_STAGE_SPRITES_DIR)) {
      const rp = path.join(PORTABLE_STAGE_SPRITES_DIR, sprite);
      if (!fs.existsSync(rp) || fs.statSync(rp).size < 10000) {
        throw new Error(`Missing or invalid MP3 sprite in release stage: ${rp}`);
      }
    }
  }

  return { fileCount: files.length, totalBytes, spriteCount: EXPECTED_SPRITES.length, urlViolations: 0 };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startServeProcess(port) {
  const tempSaveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg4-qa-serve-data-'));
  const child = spawn(process.execPath, [path.join(ROOT_DIR, 'serve.mjs')], {
    cwd: ROOT_DIR,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SAVE_DIR: tempSaveDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  const exited = new Promise((_, reject) => {
    child.once('exit', (code) => {
      reject(new Error(`serve.mjs exited early with code ${code}: ${stderr.trim()}`));
    });
  });

  await Promise.race([waitForHttp(`http://127.0.0.1:${port}/api/health`), exited]);
  return {
    url: `http://127.0.0.1:${port}`,
    async stop() {
      if (!child.killed) child.kill();
      await sleep(150);
      try {
        fs.rmSync(tempSaveDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

function startSandboxHostServer(targetUrl) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Opaque Sandbox Host</title>
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;background:#0B1120;}</style>
</head>
<body>
  <iframe id="sandbox-frame" sandbox="allow-scripts" src="${targetUrl}/"></iframe>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        stop: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener(
        'error',
        (err) => reject(new Error(`CDP WebSocket error: ${err.message || err}`)),
        { once: true },
      );
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params, msg.sessionId);
        }
      }
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async eval(expression, { sessionId, contextId, awaitPromise = true } = {}) {
    const params = {
      expression,
      returnByValue: true,
      awaitPromise,
    };
    if (contextId !== undefined) params.contextId = contextId;
    const res = await this.send('Runtime.evaluate', params, sessionId);
    if (res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Unknown evaluation exception';
      throw new Error(`Page eval error: ${text}`);
    }
    return res.result?.value;
  }

  async waitFor(expression, { timeoutMs = 10000, intervalMs = 80, sessionId, contextId, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await this.eval(expression, { sessionId, contextId });
        if (val) return val;
      } catch {
        // retry while navigating
      }
      await sleep(intervalMs);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
    }
  }
}

async function launchBrowser() {
  const executable = findBrowserExecutable();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg4-qa-chrome-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';

  const wsUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for DevTools WebSocket URL. stderr:\n${stderr}`));
    }, 15000);

    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
    proc.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Browser exited early (${code}):\n${stderr}`));
    });
  });

  return {
    executable,
    wsUrl,
    async close() {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await sleep(250);
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // ignore Windows lock race
      }
    },
  };
}

function attachPageTrackers(cdp, sessionId) {
  const tracker = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    mp3Responses: [],
  };

  cdp.on('Runtime.consoleAPICalled', (params, sid) => {
    if (sid !== sessionId) return;
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
      tracker.consoleErrors.push(text);
    }
  });

  cdp.on('Runtime.exceptionThrown', (params, sid) => {
    if (sid !== sessionId) return;
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      'Uncaught exception';
    tracker.pageErrors.push(desc);
  });

  cdp.on('Network.loadingFailed', (params, sid) => {
    if (sid !== sessionId) return;
    if (params.canceled) return;
    tracker.failedRequests.push(`${params.type || 'req'}: ${params.errorText || 'failed'}`);
  });

  cdp.on('Network.responseReceived', (params, sid) => {
    if (sid !== sessionId) return;
    const status = params.response?.status ?? 0;
    const url = params.response?.url ?? '';
    const mimeType = params.response?.mimeType ?? '';
    if (/\.mp3(\?|$)/i.test(url)) {
      tracker.mp3Responses.push({ url, status, mimeType });
    }
    if (status >= 400 && !url.endsWith('/favicon.ico')) {
      tracker.failedRequests.push(`HTTP ${status}: ${url}`);
    }
  });

  return tracker;
}

async function openTabSession(cdp, { width, height, mobile = false, deviceScaleFactor = 1 }) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor, mobile },
    sessionId,
  );
  const tracker = attachPageTrackers(cdp, sessionId);
  return { targetId, sessionId, tracker };
}

async function capturePng(cdp, sessionId, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await cdp.eval(
    'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
    { sessionId },
  );
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
}

async function checkOverflow(cdp, sessionId, label) {
  const info = await cdp.eval(
    `(() => {
      const docEl = document.documentElement;
      const body = document.body;
      const clientWidth = docEl.clientWidth;
      const scrollWidth = Math.max(docEl.scrollWidth, body.scrollWidth);
      const offenders = [];
      for (const el of document.querySelectorAll('#app *')) {
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.right > clientWidth + 1.5 || r.left < -1.5)) {
          offenders.push({ tag: el.tagName, cls: el.className, left: Math.round(r.left), right: Math.round(r.right), clientWidth });
          if (offenders.length >= 6) break;
        }
      }
      return { clientWidth, scrollWidth, overflow: scrollWidth > clientWidth + 1, offenders };
    })()`,
    { sessionId },
  );
  if (info.overflow) {
    throw new Error(
      `Horizontal overflow on ${label}: scrollWidth=${info.scrollWidth} > clientWidth=${info.clientWidth}; offenders=${JSON.stringify(info.offenders)}`,
    );
  }
  return info;
}

function assertCleanErrors(tracker, label) {
  const problems = [
    ...tracker.consoleErrors.map((e) => `console.error: ${e}`),
    ...tracker.pageErrors.map((e) => `pageerror: ${e}`),
    ...tracker.failedRequests.map((e) => `network: ${e}`),
  ];
  if (problems.length > 0) {
    throw new Error(`Runtime errors during ${label}:\n  - ${problems.join('\n  - ')}`);
  }
}

function assertTierCounts(tierBreakdown, contextLabel) {
  for (const [tier, expected] of Object.entries(EXPECTED_TIERS)) {
    const actual = tierBreakdown?.[tier]?.total;
    if (actual !== expected) {
      throw new Error(`${contextLabel}: expected tier ${tier}=${expected}, got ${actual}`);
    }
  }
}

async function runDesktopFlow(cdp, baseUrl) {
  const tab = await openTabSession(cdp, { width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 });
  const { sessionId, targetId, tracker } = tab;

  try {
    await cdp.send('Page.navigate', { url: `${baseUrl}/` }, sessionId);
    await cdp.waitFor('Boolean(window.__omGame && document.querySelector("[data-dash=\\"start-run\\"]"))', {
      sessionId,
      label: 'Dashboard & window.__omGame boot',
    });
    await sleep(250);

    // 1. Lazy audio check: ZERO MP3 sprites fetched on boot!
    if (tracker.mp3Responses.length !== 0) {
      throw new Error(`Expected 0 MP3 sprite fetches on Dashboard boot (lazy preload), got ${tracker.mp3Responses.length}`);
    }

    // 2. Verify all 2,150 words & 4 tiers loaded
    const stats = await cdp.eval('window.__omGame.getStats()', { sessionId });
    const stateJson = await cdp.eval('JSON.stringify(window.__omGame.getState())', { sessionId });
    const stateBytes = Buffer.byteLength(stateJson, 'utf8');
    if (stats.totalBankItems !== EXPECTED_BANK_ITEMS) {
      throw new Error(`Expected ${EXPECTED_BANK_ITEMS} total bank items, got ${stats.totalBankItems}`);
    }
    assertTierCounts(stats.tierBreakdown, 'Desktop Dashboard');
    if (stats.audioMode !== 'mp3-sprites' || stats.mappedClipCount !== EXPECTED_BANK_ITEMS) {
      throw new Error(
        `Expected audioMode="mp3-sprites" & mappedClipCount=${EXPECTED_BANK_ITEMS}, got ${JSON.stringify({
          audioMode: stats.audioMode,
          mappedClipCount: stats.mappedClipCount,
        })}`,
      );
    }
    if (stateBytes >= MAX_STATE_BYTES) {
      throw new Error(`window.__omGame.getState() size ${stateBytes}B >= ${MAX_STATE_BYTES}B`);
    }

    // 3. Verify 10/10 self-tests
    const selfTests = await cdp.eval('window.__omGame.runSelfTests()', { sessionId });
    if (!selfTests?.passed || selfTests.count < 10) {
      throw new Error(`window.__omGame.runSelfTests() failed or count<10: ${JSON.stringify(selfTests)}`);
    }

    // 4. Exercise Track A (China G9->Sec4) bilingual ramp + Bridge Pack (1500 <-> 2150) + CN Hints toggle
    if (stats.activePoolTotal !== 1500 || stats.includeBridge !== false || stats.showCnGlossInStage2 !== false) {
      throw new Error(
        `Expected default Track B activePoolTotal=1500, includeBridge=false, showCnGlossInStage2=false, got ${JSON.stringify(stats)}`,
      );
    }
    // Click Track A -> MUST auto-enable BOTH includeBridge=true (2150) AND showCnGlossInStage2=true!
    await cdp.eval('document.querySelector("[data-dash=\\"track-A\\"]").click()', { sessionId });
    await cdp.waitFor(
      `(() => {
        const s = window.__omGame.getStats();
        const q = (document.querySelector('[data-dash="queue-order"]')?.innerText || '').toLowerCase();
        const cn = (document.querySelector('[data-dash="toggle-cn-hints"]')?.innerText || '').toUpperCase();
        return s.track === 'A' && s.includeBridge === true && s.showCnGlossInStage2 === true && s.activePoolTotal === 2150 && q.includes('bridge') && cn.includes('ON');
      })()`,
      { sessionId, label: 'Track A auto-enables Bridge (2150) + CN Hints ON' },
    );

    // Toggle Bridge OFF -> 1500, then ON -> 2150 (wait for aria-pressed DOM re-render between clicks)
    await cdp.eval('document.querySelector("[data-dash=\\"toggle-bridge\\"]").click()', { sessionId });
    await cdp.waitFor(
      'window.__omGame.getStats().activePoolTotal === 1500 && document.querySelector("[data-dash=\\"toggle-bridge\\"]")?.getAttribute("aria-pressed") === "false"',
      { sessionId, label: 'Bridge OFF -> 1500' },
    );
    await cdp.eval('document.querySelector("[data-dash=\\"toggle-bridge\\"]").click()', { sessionId });
    await cdp.waitFor(
      'window.__omGame.getStats().activePoolTotal === 2150 && document.querySelector("[data-dash=\\"toggle-bridge\\"]")?.getAttribute("aria-pressed") === "true"',
      { sessionId, label: 'Bridge ON -> 2150' },
    );

    // Switch back to Track B with Bridge OFF + CN Hints OFF so we test toggling CN Hints ON mid-run during Stage 2
    await cdp.eval('document.querySelector("[data-dash=\\"track-B\\"]").click()', { sessionId });
    await cdp.waitFor(
      'window.__omGame.getStats().track === "B" && document.querySelector("[data-dash=\\"track-B\\"]")?.getAttribute("aria-pressed") === "true"',
      { sessionId, label: 'Track B selected' },
    );
    await cdp.eval('if (window.__omGame.getStats().includeBridge) document.querySelector("[data-dash=\\"toggle-bridge\\"]").click()', {
      sessionId,
    });
    await cdp.waitFor(
      'window.__omGame.getStats().activePoolTotal === 1500 && document.querySelector("[data-dash=\\"toggle-bridge\\"]")?.getAttribute("aria-pressed") === "false"',
      { sessionId, label: 'Bridge OFF baseline' },
    );
    await cdp.eval('if (window.__omGame.getStats().showCnGlossInStage2) document.querySelector("[data-dash=\\"toggle-cn-hints\\"]").click()', {
      sessionId,
    });
    await cdp.waitFor(
      'window.__omGame.getStats().showCnGlossInStage2 === false && document.querySelector("[data-dash=\\"toggle-cn-hints\\"]")?.getAttribute("aria-pressed") === "false"',
      { sessionId, label: 'CN Hints OFF baseline' },
    );
    await checkOverflow(cdp, sessionId, 'desktop-dashboard-1280x720');

    // 5. Diagnostic 42-item flow
    await cdp.eval('document.querySelector("[data-dash=\\"start-diagnostic\\"]").click()', { sessionId });
    await cdp.waitFor('document.body.innerText.includes("1 / 42")', { sessionId, label: 'Diagnostic 1 / 42' });
    await checkOverflow(cdp, sessionId, 'desktop-diagnostic-1280x720');
    await cdp.eval('document.querySelector("[data-diag-opt=\\"0\\"]").click()', { sessionId });
    await cdp.waitFor('document.body.innerText.includes("2 / 42")', { sessionId, label: 'Diagnostic 2 / 42' });
    await cdp.eval('document.querySelector("[data-diag=\\"unknown\\"]").click()', { sessionId });
    await cdp.waitFor('document.body.innerText.includes("3 / 42")', { sessionId, label: 'Diagnostic 3 / 42' });
    await cdp.eval('document.querySelector("[data-diag=\\"cancel\\"]").click()', { sessionId });
    await cdp.waitFor('Boolean(document.querySelector("[data-dash=\\"start-run\\"]"))', { sessionId, label: 'Diagnostic exit' });

    // 6. Full 4-wave Signal-Breaker Run + LIVE mid-run Stage 2 CN Hints toggle check + lazy sprite check
    await cdp.eval('document.querySelector("[data-dash=\\"start-run\\"]").click()', { sessionId });
    await cdp.waitFor('Boolean(document.querySelector(".hud-bar") && document.querySelector(".prompt-card"))', {
      sessionId,
      label: 'Signal-Breaker Run start',
    });
    await cdp.eval('document.querySelector("[data-prompt=\\"audio\\"]")?.click()', { sessionId });
    await sleep(300);

    const initialRunState = await cdp.eval('window.__omGame.getState()', { sessionId });
    const missRes = await cdp.eval('window.__omGame.sendAction({ type: "answer_wrong" })', { sessionId });
    if (!missRes?.ok || missRes.state.quarantineCount < 1) {
      throw new Error(`Expected quarantineCount >= 1 after miss, got ${JSON.stringify(missRes)}`);
    }

    const hit1 = await cdp.eval('window.__omGame.sendAction({ type: "answer_correct" })', { sessionId });
    const hit2 = await cdp.eval('window.__omGame.sendAction({ type: "answer_correct" })', { sessionId });
    await checkOverflow(cdp, sessionId, 'desktop-active-run-1280x720');

    const wavesSeen = new Set([initialRunState.wave]);
    const stagesSeen = new Set([initialRunState.currentPrompt?.stage].filter(Boolean));
    let stage2LiveCnToggleVerified = false;
    let steps = 0;
    let finalState = hit2.state;

    while (steps < 80 && finalState.wave !== 'run_complete') {
      // As soon as we land on a Stage 2 prompt, test live HUD CN Hints toggle in-place!
      if (!stage2LiveCnToggleVerified && finalState.currentPrompt?.stage === 2) {
        await sleep(350);
        const before = await cdp.eval(
          `(() => ({
            uid: window.__omGame.getState().currentPrompt?.uid,
            timerSec: parseFloat((document.querySelector('[data-prompt="timer-text"]')?.textContent || '0').replace(/[^0-9.]/g, '')),
            choices: [...document.querySelectorAll('.choice-btn')].map(b => b.innerText.trim()),
            stemText: document.querySelector('[data-prompt="stem-slot"]')?.innerText || '',
            hudLabel: document.querySelector('[data-hud="cn-hints"]')?.innerText?.trim() || '',
          }))()`,
          { sessionId },
        );

        // Click HUD CN Hints button to turn ON live in-place
        await cdp.eval('document.querySelector("[data-hud=\\"cn-hints\\"]").click()', { sessionId });
        await cdp.waitFor(
          '(document.querySelector("[data-hud=\\"cn-hints\\"]")?.innerText || "").toUpperCase().includes("ON")',
          { sessionId, label: 'Mid-run HUD CN Hints -> ON' },
        );
        await sleep(120);

        const afterOn = await cdp.eval(
          `(() => ({
            uid: window.__omGame.getState().currentPrompt?.uid,
            timerSec: parseFloat((document.querySelector('[data-prompt="timer-text"]')?.textContent || '0').replace(/[^0-9.]/g, '')),
            choices: [...document.querySelectorAll('.choice-btn')].map(b => b.innerText.trim()),
            stemText: document.querySelector('[data-prompt="stem-slot"]')?.innerText || '',
            hudLabel: document.querySelector('[data-hud="cn-hints"]')?.innerText?.trim() || '',
          }))()`,
          { sessionId },
        );

        // Toggle back OFF live in-place to confirm bidirectional update
        await cdp.eval('document.querySelector("[data-hud=\\"cn-hints\\"]").click()', { sessionId });
        await cdp.waitFor(
          '(document.querySelector("[data-hud=\\"cn-hints\\"]")?.innerText || "").toUpperCase().includes("OFF")',
          { sessionId, label: 'Mid-run HUD CN Hints -> OFF' },
        );
        const afterOff = await cdp.eval(
          `(() => ({
            uid: window.__omGame.getState().currentPrompt?.uid,
            timerSec: parseFloat((document.querySelector('[data-prompt="timer-text"]')?.textContent || '0').replace(/[^0-9.]/g, '')),
            choices: [...document.querySelectorAll('.choice-btn')].map(b => b.innerText.trim()),
            stemText: document.querySelector('[data-prompt="stem-slot"]')?.innerText || '',
          }))()`,
          { sessionId },
        );

        const hasCjkBefore = /[\u4e00-\u9fff]/.test(before.stemText);
        const hasCjkOn = /[\u4e00-\u9fff]/.test(afterOn.stemText);
        const hasCjkOff = /[\u4e00-\u9fff]/.test(afterOff.stemText);

        if (before.uid !== afterOn.uid || before.uid !== afterOff.uid) {
          throw new Error(`Stage 2 CN toggle changed prompt uid: ${before.uid} -> ${afterOn.uid} -> ${afterOff.uid}`);
        }
        if (JSON.stringify(before.choices) !== JSON.stringify(afterOn.choices)) {
          throw new Error('Stage 2 CN toggle mutated/reset choices');
        }
        if (afterOn.timerSec > before.timerSec + 0.15 || afterOff.timerSec > afterOn.timerSec + 0.15) {
          throw new Error(`Stage 2 CN toggle reset timer: ${before.timerSec}s -> ${afterOn.timerSec}s -> ${afterOff.timerSec}s`);
        }
        if (hasCjkBefore || !hasCjkOn || hasCjkOff) {
          throw new Error(
            `Stage 2 CN toggle did not update CJK cue in-place (before=${hasCjkBefore}, on=${hasCjkOn}, off=${hasCjkOff}): on="${afterOn.stemText}"`,
          );
        }
        stage2LiveCnToggleVerified = true;
      }

      steps++;
      if (finalState.wave === 'relic_draft') {
        const relicRes = await cdp.eval('window.__omGame.sendAction({ type: "choose_relic" })', { sessionId });
        finalState = relicRes.state;
      } else {
        const stepRes = await cdp.eval('window.__omGame.sendAction({ type: "answer_correct" })', { sessionId });
        finalState = stepRes.state;
      }
      wavesSeen.add(finalState.wave);
      if (finalState.currentPrompt?.stage) stagesSeen.add(finalState.currentPrompt.stage);
    }

    if (!stage2LiveCnToggleVerified) {
      throw new Error('Never reached a Stage 2 prompt to verify live HUD CN Hints toggle');
    }
    if (!wavesSeen.has('context_shield') || !wavesSeen.has('relic_draft') || !wavesSeen.has('run_complete')) {
      throw new Error(`Incomplete wave progression: waves=${[...wavesSeen].join(', ')}`);
    }
    if (stagesSeen.size < 2) {
      throw new Error(`Expected multi-stage progression (>=2 stages), saw stages=${[...stagesSeen].join(', ')}`);
    }

    const validMp3 = tracker.mp3Responses.filter((r) => r.status === 200 && r.mimeType.includes('audio/mpeg'));
    const distinctSprites = [...new Set(validMp3.map((r) => path.basename(new URL(r.url).pathname)))];
    if (distinctSprites.length < 1 || distinctSprites.length > 2) {
      throw new Error(
        `Lazy audio preload check failed: expected 1..2 distinct sprites per run (never all 22!), got ${distinctSprites.length}: ${distinctSprites.join(', ')}`,
      );
    }

    assertCleanErrors(tracker, 'desktop-1280x720');
    return {
      totalBankItems: stats.totalBankItems,
      audioMode: stats.audioMode,
      mappedClipCount: stats.mappedClipCount,
      stateBytes,
      selfTestsCount: selfTests.count,
      wavesSeen: [...wavesSeen],
      stagesSeen: [...stagesSeen],
      distinctSprites,
      stage2LiveCnToggleVerified,
      bootMp3Count: 0,
    };
  } finally {
    await cdp.send('Target.closeTarget', { targetId });
  }
}

async function runMobileFlow(cdp, baseUrl, screenshotsDir) {
  const tab = await openTabSession(cdp, { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
  const { sessionId, targetId, tracker } = tab;

  try {
    await cdp.send('Page.navigate', { url: `${baseUrl}/` }, sessionId);
    await cdp.waitFor('Boolean(window.__omGame && document.querySelector("[data-dash=\\"start-run\\"]"))', {
      sessionId,
      label: 'Mobile Dashboard boot',
    });
    await checkOverflow(cdp, sessionId, 'mobile-dashboard-390x844');

    const gridInfo = await cdp.eval(
      `(() => {
        const cards = [...document.querySelectorAll('[data-tier-card]')];
        const rects = cards.map(c => c.getBoundingClientRect());
        const ys = [...new Set(rects.map(r => Math.round(r.top / 20)))];
        const hasBridgeAndCn = Boolean(
          document.querySelector('[data-dash="toggle-bridge"]') &&
          document.querySelector('[data-dash="toggle-cn-hints"]')
        );
        return { cardCount: cards.length, rowCount: ys.length, hasBridgeAndCn };
      })()`,
      { sessionId },
    );
    if (gridInfo.cardCount !== 4 || gridInfo.rowCount !== 2 || !gridInfo.hasBridgeAndCn) {
      throw new Error(`Expected 4 tier cards (2x2) + Bridge & CN Hints pills on mobile, got ${JSON.stringify(gridInfo)}`);
    }

    // Active run check on mobile (incl. HUD CN Hints pill + >=52px touch targets + screenshot)
    await cdp.eval('document.querySelector("[data-dash=\\"start-run\\"]").click()', { sessionId });
    await cdp.waitFor('Boolean(document.querySelector(".hud-bar") && document.querySelector(".choice-btn") && document.querySelector("[data-hud=\\"cn-hints\\"]"))', {
      sessionId,
      label: 'Mobile Run start with HUD CN Hints pill',
    });
    await checkOverflow(cdp, sessionId, 'mobile-active-run-390x844');

    const minTouchHeight = await cdp.eval(
      `Math.min(...[...document.querySelectorAll('.choice-btn')].map(el => Math.round(el.getBoundingClientRect().height)))`,
      { sessionId },
    );
    if (!Number.isFinite(minTouchHeight) || minTouchHeight < 52) {
      throw new Error(`Mobile choice touch target height ${minTouchHeight}px < 52px minimum`);
    }

    if (screenshotsDir) {
      await capturePng(cdp, sessionId, path.join(screenshotsDir, 'mobile-v3-390x844.png'));
    }

    assertCleanErrors(tracker, 'mobile-390x844');
    return { width: 390, height: 844, overflow: false, tierCards: gridInfo.cardCount, tierRows: gridInfo.rowCount, minTouchHeight };
  } finally {
    await cdp.send('Target.closeTarget', { targetId });
  }
}

async function runOpaqueSandboxTest(cdp, baseUrl) {
  const host = await startSandboxHostServer(baseUrl);
  const tab = await openTabSession(cdp, { width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 });
  const { sessionId, targetId, tracker } = tab;

  let iframeSessionId = null;
  const iframeErrors = {
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
  };

  cdp.on('Target.attachedToTarget', (params, sid) => {
    if (sid !== sessionId) return;
    if (params.targetInfo?.type === 'iframe' && params.sessionId) {
      iframeSessionId = params.sessionId;
      void cdp.send('Runtime.enable', {}, iframeSessionId).catch(() => {});
      void cdp.send('Network.enable', {}, iframeSessionId).catch(() => {});
      void cdp.send('Log.enable', {}, iframeSessionId).catch(() => {});
    }
  });

  cdp.on('Runtime.consoleAPICalled', (params, sid) => {
    if (sid !== iframeSessionId) return;
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
      iframeErrors.consoleErrors.push(text);
    }
  });
  cdp.on('Runtime.exceptionThrown', (params, sid) => {
    if (sid !== iframeSessionId) return;
    const desc =
      params.exceptionDetails?.exception?.description ||
      params.exceptionDetails?.text ||
      'Uncaught exception';
    iframeErrors.pageErrors.push(desc);
  });
  cdp.on('Network.loadingFailed', (params, sid) => {
    if (sid !== iframeSessionId) return;
    if (params.canceled) return;
    iframeErrors.failedRequests.push(`${params.type || 'req'}: ${params.errorText || 'failed'}`);
  });
  cdp.on('Log.entryAdded', (params, sid) => {
    if (sid !== iframeSessionId) return;
    if (params.entry?.level === 'error') {
      iframeErrors.consoleErrors.push(params.entry.text || 'Log error');
    }
  });

  try {
    await cdp.send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
      sessionId,
    );
    await cdp.send('Page.navigate', { url: host.url }, sessionId);

    let sandboxInfo = null;
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (iframeSessionId) {
        try {
          const val = await cdp.eval(
            `window.__omGame && document.querySelector('.sandbox-pill') ? ({
              origin: window.origin,
              state: window.__omGame.getState(),
              stats: window.__omGame.getStats(),
              pillText: document.querySelector('.sandbox-pill')?.innerText?.trim() || '',
            }) : null`,
            { sessionId: iframeSessionId },
          );
          if (val) {
            sandboxInfo = val;
            break;
          }
        } catch {
          // still loading
        }
      }
      await sleep(120);
    }

    if (!sandboxInfo) {
      assertCleanErrors(iframeErrors, 'opaque-sandbox-iframe');
      assertCleanErrors(tracker, 'opaque-sandbox-host');
      throw new Error('Sandboxed iframe did not boot window.__omGame or render .sandbox-pill within 10s');
    }

    if (sandboxInfo.origin !== 'null') {
      throw new Error(`Expected opaque origin "null", got ${sandboxInfo.origin}`);
    }
    if (!sandboxInfo.state.isSandboxed || sandboxInfo.state.storageBackend !== 'memory') {
      throw new Error(`Expected memory sandbox fallback, got ${JSON.stringify(sandboxInfo.state)}`);
    }
    if (sandboxInfo.stats.totalBankItems !== EXPECTED_BANK_ITEMS) {
      throw new Error(`Expected ${EXPECTED_BANK_ITEMS} words in sandbox, got ${sandboxInfo.stats.totalBankItems}`);
    }
    if (sandboxInfo.stats.audioMode !== 'mp3-sprites' || sandboxInfo.stats.mappedClipCount !== EXPECTED_BANK_ITEMS) {
      throw new Error(`Expected mp3-sprites (2150) in sandbox, got ${JSON.stringify(sandboxInfo.stats)}`);
    }
    if (!sandboxInfo.pillText.includes('Sandbox Preview')) {
      throw new Error(`Missing sandbox warning banner text: "${sandboxInfo.pillText}"`);
    }

    assertCleanErrors(iframeErrors, 'opaque-sandbox-iframe');
    assertCleanErrors(tracker, 'opaque-sandbox-host');
    return {
      origin: sandboxInfo.origin,
      isSandboxed: sandboxInfo.state.isSandboxed,
      storageBackend: sandboxInfo.state.storageBackend,
      totalBankItems: sandboxInfo.stats.totalBankItems,
      audioMode: sandboxInfo.stats.audioMode,
      mappedClipCount: sandboxInfo.stats.mappedClipCount,
    };
  } finally {
    await cdp.send('Target.closeTarget', { targetId });
    await host.stop();
  }
}

async function runPortableZipV3PersistenceTest(cdp, portablePort, screenshotsDir) {
  if (!fs.existsSync(PORTABLE_ZIP_PATH)) {
    throw new Error(`Portable ZIP v3.0 not found: ${PORTABLE_ZIP_PATH}. Run \`npm.cmd run build:portable\` first.`);
  }

  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg4-portable-v3-qa-'));
  let psProc = null;

  try {
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Expand-Archive -LiteralPath '${PORTABLE_ZIP_PATH.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
      ],
      { stdio: 'pipe' },
    );

    let portableRoot = extractDir;
    if (!fs.existsSync(path.join(portableRoot, 'app-server.ps1'))) {
      const subdirs = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      const found = subdirs.find((d) => fs.existsSync(path.join(extractDir, d.name, 'app-server.ps1')));
      if (!found) {
        throw new Error(`app-server.ps1 not found after extracting ${PORTABLE_ZIP_PATH}`);
      }
      portableRoot = path.join(extractDir, found.name);
    }

    const serverScript = path.join(portableRoot, 'app-server.ps1');
    const saveJsonPath = path.join(portableRoot, 'userdata', 'save.json');

    // Verify all 22 MP3 sprites exist inside extracted ZIP
    for (const sprite of EXPECTED_SPRITES) {
      const sp = path.join(portableRoot, 'app', 'assets', 'audio', 'sprites', sprite);
      if (!fs.existsSync(sp)) {
        throw new Error(`Missing sprite in extracted portable v3.0 ZIP: ${sp}`);
      }
    }

    // Start portable PowerShell server (ZERO Node.js!)
    psProc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        serverScript,
        '-NoBrowser',
        '-StartPort',
        String(portablePort),
        '-EndPort',
        String(portablePort + 4),
      ],
      { cwd: portableRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let psStderr = '';
    psProc.stderr.on('data', (d) => {
      psStderr += d.toString();
    });

    const portableOrigin = `http://localhost:${portablePort}`;
    await waitForHttp(`${portableOrigin}/api/health`, 15000);

    // Session A ("PC #1"): Verify badges, switch to Track A (Bridge 650 + CN Hints ON), capture dashboard-v3-1280x720.png, play bridge-*.mp3, save!
    const tabA = await openTabSession(cdp, { width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 });
    let bridgeSpritePlayed = false;
    let savedCardCount = 0;
    let saveJsonBytes = 0;
    try {
      await cdp.send('Page.navigate', { url: `${portableOrigin}/` }, tabA.sessionId);
      await cdp.waitFor('Boolean(window.__omGame && document.querySelector("[data-dash=\\"start-run\\"]"))', {
        sessionId: tabA.sessionId,
        label: 'Portable v3.0 Dashboard boot (PC #1)',
      });

      const statsA = await cdp.eval('window.__omGame.getStats()', { sessionId: tabA.sessionId });
      if (statsA.storageBackend !== 'portable-file') {
        throw new Error(`Expected storageBackend="portable-file", got "${statsA.storageBackend}"`);
      }
      if (statsA.totalBankItems !== EXPECTED_BANK_ITEMS) {
        throw new Error(`Expected ${EXPECTED_BANK_ITEMS} words on portable v3.0 server, got ${statsA.totalBankItems}`);
      }
      assertTierCounts(statsA.tierBreakdown, 'Portable v3.0 Dashboard');
      if (statsA.audioMode !== 'mp3-sprites' || statsA.mappedClipCount !== EXPECTED_BANK_ITEMS) {
        throw new Error(`Expected Offline UK MP3 (2150), got ${JSON.stringify(statsA)}`);
      }

      // Switch to Track A (China G9->Sec4): verifies Bridge Pack: ON (650) + CN Hints: ON
      await cdp.eval('document.querySelector("[data-dash=\\"track-A\\"]").click()', { sessionId: tabA.sessionId });
      await cdp.waitFor(
        `(() => {
          const s = window.__omGame.getStats();
          const txt = document.body.innerText.toLowerCase();
          return s.track === 'A' && s.includeBridge === true && s.showCnGlossInStage2 === true &&
            txt.includes('portable save') && txt.includes('offline uk mp3 (2150)') &&
            txt.includes('bridge pack: on (650)') && txt.includes('cn hints: on');
        })()`,
        { sessionId: tabA.sessionId, label: 'Portable Track A badges (Bridge 650 + CN Hints ON + UK MP3 2150)' },
      );

      await checkOverflow(cdp, tabA.sessionId, 'portable-v3-dashboard-1280x720');
      if (screenshotsDir) {
        await capturePng(cdp, tabA.sessionId, path.join(screenshotsDir, 'dashboard-v3-1280x720.png'));
      }

      await cdp.eval('document.querySelector("[data-dash=\\"start-run\\"]").click()', { sessionId: tabA.sessionId });
      await cdp.waitFor('Boolean(document.querySelector(".hud-bar") && document.querySelector(".prompt-card"))', {
        sessionId: tabA.sessionId,
        label: 'Portable Track A Run start',
      });
      await cdp.eval('document.querySelector("[data-prompt=\\"audio\\"]")?.click()', { sessionId: tabA.sessionId });
      await sleep(300);

      await cdp.eval('window.__omGame.sendAction({ type: "answer_correct" })', { sessionId: tabA.sessionId });
      await cdp.eval('window.__omGame.sendAction({ type: "answer_wrong" })', { sessionId: tabA.sessionId });
      await cdp.eval('window.__omGame.sendAction({ type: "answer_correct" })', { sessionId: tabA.sessionId });

      let savedOnDisk = null;
      const flushDeadline = Date.now() + 5000;
      while (Date.now() < flushDeadline) {
        if (fs.existsSync(saveJsonPath) && fs.statSync(saveJsonPath).size > 20) {
          try {
            const parsed = JSON.parse(fs.readFileSync(saveJsonPath, 'utf8'));
            if (
              parsed?.profile?.track === 'A' &&
              parsed?.profile?.includeBridge === true &&
              parsed?.profile?.showCnGlossInStage2 === true &&
              parsed?.cards &&
              Object.keys(parsed.cards).length >= 2
            ) {
              savedOnDisk = parsed;
              break;
            }
          } catch {
            // retry during atomic replace
          }
        }
        await sleep(100);
      }

      if (!savedOnDisk) {
        throw new Error(`userdata/save.json did not persist Track A + Bridge + CN Hints + >=2 cards at ${saveJsonPath}`);
      }
      savedCardCount = Object.keys(savedOnDisk.cards).length;
      saveJsonBytes = fs.statSync(saveJsonPath).size;

      const validPortableMp3 = tabA.tracker.mp3Responses.filter(
        (r) => r.status === 200 && r.mimeType.includes('audio/mpeg'),
      );
      bridgeSpritePlayed = validPortableMp3.some((r) => /bridge-0[1-7]\.mp3/i.test(r.url));
      if (!bridgeSpritePlayed) {
        throw new Error(
          `Expected bridge-01..07.mp3 HTTP 200 audio/mpeg on Track A run, got ${JSON.stringify(tabA.tracker.mp3Responses)}`,
        );
      }

      assertCleanErrors(tabA.tracker, 'portable-v3-pc1');

      await cdp.send(
        'Storage.clearDataForOrigin',
        { origin: portableOrigin, storageTypes: 'all' },
        tabA.sessionId,
      );
      await cdp.send('Target.closeTarget', { targetId: tabA.targetId });
    } catch (err) {
      try {
        await cdp.send('Target.closeTarget', { targetId: tabA.targetId });
      } catch {
        // ignore
      }
      throw err;
    }

    await sleep(200);

    // Session B ("Brand-New PC #2"): Assert Track A + Bridge ON + CN Hints ON + cards auto-restore from userdata/save.json
    let restoredCards = 0;
    const tabB = await openTabSession(cdp, { width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 });
    try {
      await cdp.send('Page.navigate', { url: `${portableOrigin}/` }, tabB.sessionId);
      await cdp.waitFor('Boolean(window.__omGame && document.querySelector("[data-dash=\\"start-run\\"]"))', {
        sessionId: tabB.sessionId,
        label: 'Portable v3.0 Cross-PC Restore (PC #2)',
      });
      const statsB = await cdp.eval('window.__omGame.getStats()', { sessionId: tabB.sessionId });
      restoredCards =
        (statsB.stage1Count || 0) +
        (statsB.stage2Count || 0) +
        (statsB.stage3Count || 0) +
        (statsB.examLockedCount || 0);

      if (statsB.storageBackend !== 'portable-file') {
        throw new Error(`PC #2 expected portable-file, got ${statsB.storageBackend}`);
      }
      if (
        statsB.track !== 'A' ||
        statsB.includeBridge !== true ||
        statsB.showCnGlossInStage2 !== true ||
        statsB.activePoolTotal !== 2150
      ) {
        throw new Error(`PC #2 failed to restore Track A / Bridge / CN Hints: ${JSON.stringify(statsB)}`);
      }
      if (restoredCards < 2) {
        throw new Error(`PC #2 failed to restore cards from userdata/save.json: ${JSON.stringify(statsB)}`);
      }
      assertCleanErrors(tabB.tracker, 'portable-v3-pc2-restore');
    } finally {
      await cdp.send('Target.closeTarget', { targetId: tabB.targetId });
    }

    // Wait for tabB pagehide beacon before seeding v2.0 save.json
    await sleep(250);

    // Session C (v2.0 -> v3.0 Save Migration Test): seed realistic v2.0 save.json (Track B, includeBridge=true, 2 real cards across P0 & Bridge)
    const bridgePack = JSON.parse(fs.readFileSync(path.join(portableRoot, 'app', 'data', 'p0-bridge.json'), 'utf8'));
    const realBridgeId = bridgePack[0]?.id;
    if (!realBridgeId) {
      throw new Error('Could not read first Bridge item ID from extracted portable app/data/p0-bridge.json');
    }
    const legacyV2Save = {
      version: 1,
      exportedAt: '2026-12-02T05:00:00.000Z',
      profile: {
        schemaVersion: 1,
        createdAt: '2026-12-02T04:00:00.000Z',
        updatedAt: '2026-12-02T05:00:00.000Z',
        sprintMode: '30d',
        sprintStartDate: '2026-12-02',
        track: 'B',
        includeBridge: true,
        dailyNewTarget: 45,
        muted: false,
        showCnGlossInStage2: true,
        totalRunsCompleted: 2,
        totalRetrievals: 42,
        currentStreakDays: 2,
        dailyNewIntroduced: { '2026-12-02': 24 },
      },
      cards: {
        sg4_mitigate_v: {
          wordId: 'sg4_mitigate_v',
          stage: 2,
          stageStreak: 1,
          stage2FormatsPassed: ['2A_cloze'],
          fsrs: {
            due: '2026-12-04T05:00:00.000Z',
            stability: 4.5,
            difficulty: 5.1,
            elapsed_days: 1,
            scheduled_days: 2,
            learning_steps: 0,
            reps: 3,
            lapses: 0,
            state: 2,
            last_review: '2026-12-02T05:00:00.000Z',
          },
          avgRtMs: 2400,
          reviewCount: 3,
          lifetimeLapses: 0,
          isLeech: false,
          assumedKnown: false,
          confusedWith: {},
          lastReviewedAt: '2026-12-02T05:00:00.000Z',
        },
        [realBridgeId]: {
          wordId: realBridgeId,
          stage: 1,
          stageStreak: 1,
          stage2FormatsPassed: [],
          fsrs: {
            due: '2026-12-03T05:00:00.000Z',
            stability: 2.1,
            difficulty: 4.8,
            elapsed_days: 0,
            scheduled_days: 1,
            learning_steps: 0,
            reps: 1,
            lapses: 0,
            state: 2,
            last_review: '2026-12-02T05:00:00.000Z',
          },
          avgRtMs: 2100,
          reviewCount: 1,
          lifetimeLapses: 0,
          isLeech: false,
          assumedKnown: false,
          confusedWith: {},
          lastReviewedAt: '2026-12-02T05:00:00.000Z',
        },
      },
      sessions: [],
    };
    fs.writeFileSync(saveJsonPath, JSON.stringify(legacyV2Save, null, 2), 'utf8');

    const tabC = await openTabSession(cdp, { width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 });
    try {
      await cdp.send(
        'Storage.clearDataForOrigin',
        { origin: portableOrigin, storageTypes: 'all' },
        tabC.sessionId,
      );
      await cdp.send('Page.navigate', { url: `${portableOrigin}/` }, tabC.sessionId);
      await cdp.waitFor('Boolean(window.__omGame && document.querySelector("[data-dash=\\"start-run\\"]"))', {
        sessionId: tabC.sessionId,
        label: 'Portable v2.0 -> v3.0 upgrade boot',
      });
      const statsC = await cdp.eval('window.__omGame.getStats()', { sessionId: tabC.sessionId });
      if (
        statsC.sprintMode !== '30d' ||
        statsC.track !== 'B' ||
        statsC.includeBridge !== true ||
        statsC.showCnGlossInStage2 !== true ||
        statsC.activePoolTotal !== 2150 ||
        statsC.stage2Count !== 1 ||
        statsC.stage1Count !== 1 ||
        statsC.totalRunsCompleted !== 2
      ) {
        throw new Error(`v2.0 -> v3.0 save migration failed: ${JSON.stringify(statsC)}`);
      }
      assertCleanErrors(tabC.tracker, 'portable-v2-to-v3-upgrade');
    } finally {
      await cdp.send('Target.closeTarget', { targetId: tabC.targetId });
    }

    return {
      zipBytes: fs.statSync(PORTABLE_ZIP_PATH).size,
      saveJsonBytes,
      savedCardCount,
      restoredCards,
      bridgeSpritePlayed,
      v2UpgradeVerified: true,
      psStderr: psStderr.trim(),
    };
  } finally {
    if (psProc && !psProc.killed) {
      try {
        psProc.kill();
      } catch {
        // ignore
      }
    }
    await sleep(300);
    try {
      fs.rmSync(extractDir, { recursive: true, force: true });
    } catch {
      // ignore Windows handle release delay
    }
  }
}

async function main() {
  const { screenshotsDir, port, portablePort, skipPortable } = parseArgs(process.argv.slice(2));

  console.log('[QA] 1. Auditing dist/ for OpenGame compatibility & 22 MP3 sprites...');
  const distAudit = auditDistBundle();
  console.log(
    `[PASS] dist/ audit: ${distAudit.fileCount} files (<=${MAX_DIST_FILES}), ${(distAudit.totalBytes / 1024 / 1024).toFixed(2)} MiB (<20 MiB), ${distAudit.spriteCount}/22 MP3 sprites, 0 external URLs`,
  );

  const server = await startServeProcess(port);
  const browser = await launchBrowser();
  const cdp = new CdpClient(browser.wsUrl);

  try {
    await cdp.connect();

    console.log(`[QA] 2. Running 1280x720 desktop E2E flow against ${server.url}...`);
    const desktop = await runDesktopFlow(cdp, server.url);
    console.log(
      `[PASS] Desktop 1280x720: ${desktop.totalBankItems} words (Bridge:650/P0:500/P1:600/P2:400), audio=${desktop.audioMode} (${desktop.mappedClipCount} clips, boot=${desktop.bootMp3Count} sprites -> run=[${desktop.distinctSprites.join(', ')}]), Track A G9->Sec4 + Bridge 1500<->2150 + live Stage 2 CN Hints toggle ok, selfTests=${desktop.selfTestsCount}/${desktop.selfTestsCount}, getState=${desktop.stateBytes}B (<4 KiB), waves=[${desktop.wavesSeen.join(' -> ')}], stages=[${desktop.stagesSeen.join(',')}], 0 errors, 0 overflow`,
    );

    console.log('[QA] 3. Running 390x844 mobile 4-tier 2x2 grid & active run (incl. HUD CN Hints) check...');
    const mobile = await runMobileFlow(cdp, server.url, screenshotsDir);
    console.log(
      `[PASS] Mobile 390x844: ${mobile.tierCards} tier cards in ${mobile.tierRows} rows (2x2), HUD CN Hints present, 0 overflow, 0 errors, min choice height=${mobile.minTouchHeight}px (>=52px)`,
    );

    console.log('[QA] 4. Running opaque <iframe sandbox="allow-scripts"> boot test...');
    const sandbox = await runOpaqueSandboxTest(cdp, server.url);
    console.log(
      `[PASS] Opaque Sandbox: origin="${sandbox.origin}", backend="${sandbox.storageBackend}", ${sandbox.totalBankItems} words, audio=${sandbox.audioMode} (${sandbox.mappedClipCount}), 0 SecurityErrors`,
    );

    if (!skipPortable) {
      console.log('[QA] 5. Running Portable ZIP v3.0 extraction + app-server.ps1 + Cross-PC persistence + v2.0->v3.0 migration...');
      const portable = await runPortableZipV3PersistenceTest(cdp, portablePort, screenshotsDir);
      console.log(
        `[PASS] Portable v3.0 Green-Software: ZIP=${(portable.zipBytes / 1024 / 1024).toFixed(2)} MiB, Track A bridge-*.mp3 HTTP 200 audio/mpeg=${portable.bridgeSpritePlayed}, userdata/save.json=${portable.saveJsonBytes}B (${portable.savedCardCount} cards), cleared browser storage -> auto-restored Track A + Bridge ON + CN Hints ON + ${portable.restoredCards} cards, v2.0->v3.0 migration PASS, 0 errors`,
      );
    }

    if (screenshotsDir) {
      console.log(`[QA] Screenshots saved under: ${screenshotsDir}`);
    }
    console.log('\n[PASS] ALL SIGNAL-BREAKER SG4 v3.0 QA GATES PASSED.');
  } finally {
    cdp.close();
    await browser.close();
    await server.stop();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] QA Playtest failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
