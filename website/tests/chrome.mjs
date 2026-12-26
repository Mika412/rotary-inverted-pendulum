/**
 * Headless Chrome over the DevTools protocol for the smoke tests, using Node's
 * built-in WebSocket: no Puppeteer/Playwright dependency.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  throw new Error(`smoke: no Chrome found. Set CHROME_PATH. Tried:\n  ${CHROME_CANDIDATES.join('\n  ')}`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Wait for a *page* target. /json/version returns the browser-level endpoint,
 * which does not implement the Runtime or Page domains — connecting there fails
 * with "'Runtime.enable' wasn't found".
 */
async function waitForPageTarget(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error('smoke: Chrome never exposed a page target');
}

export class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`smoke: ${method} timed out`));
        }
      }, 30000);
    });
  }

  /** Call `handle(method, params)` for every protocol event. */
  on(handle) {
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method) handle(msg.method, msg.params);
    });
  }

  async eval(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      const e = exceptionDetails.exception;
      throw new Error(`smoke: page threw — ${exceptionDetails.text}: ` +
        `${e?.description ?? e?.value ?? JSON.stringify(exceptionDetails).slice(0, 600)}`);
    }
    return result.value;
  }
}

let failures = 0;
export const failed = () => failures;
export function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.error(`  FAIL ${name}${detail ? `\n       ${detail}` : ''}`);
  }
}

/**
 * Start Chrome with a throwaway profile. `problems` collects page errors, so a
 * failure reports the cause and not just a symptom.
 */
export async function launchChrome({ port, windowSize = '1000,800' }) {
  const chrome = await findChrome();
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'smoke-'));
  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--use-gl=swiftshader',
      '--enable-unsafe-swiftshader',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${windowSize}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let ws;
  const close = async () => {
    try {
      ws?.close();
    } catch {
      /* already gone */
    }
    proc.kill('SIGKILL');
    // Chrome keeps writing to its profile for a moment after the signal, so a
    // straight rm races it and throws ENOTEMPTY — which would otherwise surface
    // as an uncaught exception that masks the real test result.
    await sleep(500);
    try {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.warn(`smoke: could not remove ${profile} (${err.code}); ignoring`);
    }
  };

  try {
    const target = await waitForPageTarget(port);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');

    const problems = [];
    cdp.on((method, params) => {
      if (method === 'Log.entryAdded' && params.entry.level === 'error') {
        const { text, url } = params.entry;
        problems.push(url ? `${text} — ${url}` : text);
      }
      if (method === 'Runtime.exceptionThrown') {
        // `text` alone is a bare "Uncaught" — the message and stack live on the
        // exception object, and without them a failure here is undebuggable.
        const d = params.exceptionDetails;
        problems.push(d.exception?.description ?? d.exception?.value ?? d.text);
      }
    });
    return { cdp, problems, close };
  } catch (error) {
    await close();
    throw error;
  }
}
