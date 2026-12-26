/**
 * End-to-end smoke test for the assembly guide, on a desktop and a phone.
 * Run against `astro preview`, like the demo test.
 *
 *   node tests/assembly_smoke.test.mjs [baseUrl] [desktop|phone]
 *
 * Set ASSEMBLY_SMOKE_SHOTS to a directory to keep screenshots.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { check, failed, launchChrome, sleep } from './chrome.mjs';
import { STEPS } from '../src/assembly/steps.ts';

const args = process.argv.slice(2);
const BASE_URL = (args.find((a) => a.startsWith('http')) ?? 'http://localhost:4321/rotary-inverted-pendulum/')
  .replace(/\/?$/, '/');
const PAGE = `${BASE_URL}build/assembly/`;
const SHOTS = process.env.ASSEMBLY_SMOKE_SHOTS;

const VIEWPORTS = {
  desktop: { port: 9334, width: 1440, height: 900, scale: 1, mobile: false },
  phone: { port: 9335, width: 390, height: 844, scale: 3, mobile: true },
};
const wanted = args.filter((a) => a in VIEWPORTS);

const ROOT = `document.querySelector('[data-assembly]')`;

async function run(name) {
  const view = VIEWPORTS[name];
  console.log(`\n${name} ${view.width}x${view.height} — ${PAGE}`);
  const { cdp, problems, close } = await launchChrome({ port: view.port });
  try {
    const requests = [];
    const urls = new Map();
    await cdp.send('Network.enable');
    cdp.on((method, p) => {
      if (method === 'Network.requestWillBeSent') {
        urls.set(p.requestId, p.request.url);
        requests.push(p.request.url);
      }
      if (method === 'Network.responseReceived' && p.response.status >= 400) {
        problems.push(`${p.response.status} ${p.response.url}`);
      }
      if (method === 'Network.loadingFailed' && !p.canceled) {
        problems.push(`${p.errorText} ${urls.get(p.requestId)}`);
      }
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: view.width, height: view.height, deviceScaleFactor: view.scale, mobile: view.mobile,
    });
    if (view.mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const motion = (reduce) =>
      cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }],
      });

    const until = async (expression, timeoutMs = 20000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await cdp.eval(expression).catch(() => false)) return true;
        await sleep(50);
      }
      return false;
    };
    const settled = (id) =>
      until(`${ROOT}?.dataset.step === '${id}' && ${ROOT}.dataset.playing === 'false'`);
    const open = async (url) => {
      // Via about:blank, so a change of hash alone still loads the page afresh.
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await cdp.send('Page.navigate', { url });
      return until(`location.href !== 'about:blank' && ${ROOT}?.dataset.ready === 'true'`);
    };
    const click = (selector) => cdp.eval(`document.querySelector('${selector}').click()`);
    const overflow = () =>
      cdp.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    const shot = async (file) => {
      if (!SHOTS) return;
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await fs.writeFile(path.join(SHOTS, `${file}.png`), Buffer.from(data, 'base64'));
    };

    // The home page must not pay for the guide. Its own demo does use three.js.
    await cdp.send('Page.navigate', { url: BASE_URL });
    await until(`document.readyState === 'complete'`);
    await sleep(1500);
    const leaked = requests.filter((u) => /\/assembly\/|AssemblyGuide|\/_astro\/scene\./.test(u));
    check('the home page requests nothing of the guide', leaked.length === 0, leaked.join('\n       '));

    await motion(true);
    check('the guide becomes ready', await open(PAGE));
    check('it starts on the first step', await settled(STEPS[0].id));

    const wrong = [];
    let widest = 0;
    const visit = async (selector, step) => {
      await click(selector);
      if (!(await settled(step.id))) wrong.push(step.id);
      widest = Math.max(widest, await overflow());
    };
    for (const step of STEPS.slice(1)) await visit('[data-next]', step);
    check('Next walks to the last step', wrong.length === 0, wrong.join(', '));
    wrong.length = 0;
    for (const step of STEPS.slice(0, -1).reverse()) await visit('[data-prev]', step);
    check('Back walks to the first step', wrong.length === 0, wrong.join(', '));

    const middle = STEPS.findIndex((s) => s.id === 'driver');
    await click(`[data-segment][href="#step-${STEPS[middle].id}"]`);
    check('a step opens from its link', await settled(STEPS[middle].id));
    check('the address follows', (await cdp.eval('location.hash')) === `#step-${STEPS[middle].id}`);
    await shot(`${name}-light-or-default`);

    const drawn = () => cdp.eval(`document.querySelector('[data-panel]:not([hidden])').innerText`);
    await click('[data-choose="drv8825"]');
    const before = await drawn();
    await click('[data-choose="tmc2209"]');
    const after = await drawn();
    check('switching the driver changes the step text',
      before !== after && after.includes('VM sits') && !after.includes('DRV8825'), after.slice(0, 200));
    await click('[data-choose="drv8825"]');

    for (const theme of ['light', 'dark']) {
      await cdp.eval(`document.documentElement.dataset.theme = '${theme}'`);
      await sleep(200);
      await shot(`${name}-${theme}`);
    }

    check('a step in the address opens it', (await open(`${PAGE}#step-signal-wires`)) && (await settled('signal-wires')));
    await shot(`${name}-wires`);
    if (view.mobile) {
      await click('[data-handle]');
      await sleep(300);
      check('the sheet folds', await cdp.eval(
        `getComputedStyle(document.querySelector('[data-panel]:not([hidden]) [data-body]')).display === 'none'`
      ));
      await shot(`${name}-folded`);
      await click('[data-handle]');
    }

    // The guide fills the window, so the steps beside the model must let the page scroll on.
    const wheelAt = await cdp.eval(`(() => {
      const r = document.querySelector('[data-panel]:not([hidden]) [data-body]').getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    })()`);
    for (let i = 0; i < 6; i += 1) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheelAt[0], y: wheelAt[1], deltaX: 0, deltaY: 400 });
      await sleep(150);
    }
    check('scrolling over the steps reaches the text below', await until('scrollY > 0', 3000));
    await cdp.eval(`document.querySelector('[data-panel]:not([hidden]) a[href="#all-steps"]').click()`);
    check('"All steps" leads to the text', await until(
      `Math.abs(document.getElementById('all-steps').getBoundingClientRect().top) < innerHeight / 2`, 3000));

    await motion(false);
    await open(`${PAGE}#step-${STEPS[middle].id}`);
    for (const step of STEPS.slice(middle + 1, middle + 3)) {
      await click('[data-next]');
      check(`${step.id} plays and finishes with motion on`, await settled(step.id));
    }

    const [mid, end] = [STEPS[middle + 3], STEPS[middle + 4]];
    await click('[data-next]');
    await sleep(600);
    await click('[data-choose="tmc2209"]');
    check('switching the driver while a step plays lets it finish',
      (await cdp.eval(`${ROOT}.dataset.playing`)) === 'true' && (await settled(mid.id)));
    await click('[data-next]');
    await sleep(400);
    await click('[data-replay]');
    await sleep(400);
    await click('[data-prev]');
    check('Next, Play again and Back in a hurry end on the right step', await settled(mid.id), `not on ${mid.id}, next to ${end.id}`);

    widest = Math.max(widest, await overflow());
    check('nothing overflows sideways', widest <= 0, `${widest} px too wide`);
    check('no console errors or failed requests', problems.length === 0, problems.join('\n       '));
  } finally {
    await close();
  }
}

for (const name of wanted.length ? wanted : Object.keys(VIEWPORTS)) await run(name);

console.log(failed() === 0 ? '\nall checks passed' : `\n${failed()} check(s) failed`);
process.exit(failed() === 0 ? 0 : 1);
