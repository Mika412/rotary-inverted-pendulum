/**
 * End-to-end smoke test for the landing-page demo, in a real browser.
 *
 * The unit tests cover the control loop and the transform maths, but neither
 * would catch the failures that actually happen here: a Draco decoder served
 * from the wrong path, a WASM asset the bundler mangled, a worker a strict host
 * blocks. Those only show up when a browser loads the built site.
 *
 * Drives headless Chrome over the DevTools protocol using Node's built-in
 * WebSocket — no Puppeteer/Playwright dependency. Deliberately avoids
 * --virtual-time-budget, which does not advance inside Web Workers and so
 * deadlocks the Draco decode.
 *
 *   node tests/demo_smoke.test.mjs [baseUrl]
 */

import fs from 'node:fs/promises';
import { check, failed, launchChrome, sleep } from './chrome.mjs';

const BASE_URL = process.argv[2] ?? 'http://localhost:4321/rotary-inverted-pendulum/';

const { cdp, problems, close } = await launchChrome({ port: 9333 });
try {
  console.log(`loading ${BASE_URL}\n`);
  await cdp.send('Page.navigate', { url: BASE_URL });

  // Confirm we actually reached the site before judging the demo. Pointed at a
  // dead port, every later check reads as "the demo did not initialise", which
  // is a confusing way to learn the URL was wrong.
  const reachedSite = await (async () => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const found = await cdp.eval(`!!document.querySelector('[data-demo]')`);
      if (found) return true;
      await sleep(250);
    }
    return false;
  })();
  if (!reachedSite) {
    const info = await cdp.eval(
      `JSON.stringify({ url: location.href, title: document.title })`
    );
    console.error(
      `  FAIL the page has no demo root — is the site actually served at this URL?\n` +
        `       ${info}`
    );
    check('the demo page was reached', false);
  }

  // Wait for the demo to signal readiness, which it sets only after the meshes
  // have decoded and the first frame is scheduled.
  const deadline = Date.now() + 30000;
  let ready = false;
  let status = '';
  while (Date.now() < deadline) {
    const state = await cdp.eval(`
      (() => {
        const root = document.querySelector('[data-demo]');
        if (!root) return null;
        return {
          ready: root.dataset.ready === 'true',
          status: root.querySelector('[data-status]')?.textContent ?? '',
        };
      })()
    `);
    if (state) {
      ready = state.ready;
      status = state.status;
      if (ready) break;
      if (/could not|failed/i.test(status)) break;
    }
    await sleep(250);
  }

  check('the demo reports itself ready', ready, `status was "${status}"`);
  check(
    'no error is shown to the visitor',
    !/could not|failed/i.test(status),
    `status: "${status}"`
  );

  // The meshes must actually be in the scene graph, not merely fetched.
  const meshCount = await cdp.eval(`
    (() => {
      const c = document.querySelector('[data-canvas]');
      return c ? c.getAttribute('data-engine') : null;
    })()
  `);
  check('three.js initialised the canvas', typeof meshCount === 'string', String(meshCount));

  // Scroll the demo into view: that is what triggers the MuJoCo download, and
  // it is also required before any pointer coordinate is meaningful.
  await cdp.eval(
    `document.querySelector('[data-canvas]').scrollIntoView({ block: 'center' })`
  );

  // The panel plots the network's own channels, so there is no angle readout to
  // scrape any more. `cos θ` gives it back: acos maps [1, -1] onto [0°, 180°],
  // continuously and unsigned. Every threshold below is the one this test used
  // when it read a signed degrees tile — the quantity is the same, so they
  // transfer unchanged.
  const COS_TILE = '[data-plot-value="cosTheta"]';
  const uprightDeg = async () => {
    const raw = await cdp.eval(`document.querySelector('${COS_TILE}')?.textContent ?? ''`);
    const c = parseFloat(raw);
    if (!Number.isFinite(c)) return NaN;
    return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
  };

  const liveDeadline = Date.now() + 60000;
  let liveOk = false;
  while (Date.now() < liveDeadline) {
    const v = await cdp.eval(`document.querySelector('${COS_TILE}')?.textContent ?? ''`);
    if (v && v !== '—') {
      liveOk = true;
      break;
    }
    await sleep(500);
  }
  check('the live network starts stepping', liveOk);

  if (liveOk) {
    // Give the policy time to swing up (measured ~1.7 s of simulated time).
    await sleep(8000);
    const thetaDeg = await uprightDeg();
    const action = await cdp.eval(
      `document.querySelector('[data-plot-value="action"]')?.textContent ?? ''`
    );
    check(
      'the live policy gets the pendulum upright',
      Number.isFinite(thetaDeg) && thetaDeg < 25,
      `angle from upright = ${thetaDeg.toFixed(1)}° (from cos θ), action = ${action}`
    );

    // Drag the pendulum with REAL pointer events. Nothing else exercises this
    // path: the unit tests call the controller directly, and merely loading
    // the page never touches the renderer's pointer handlers — so a method
    // missing from the drag chain shows up here and nowhere else.
    //
    // Scroll first: getBoundingClientRect is viewport-relative and the canvas
    // sits below the fold, so events aimed at an unscrolled rect land nowhere.
    await cdp.eval(
      `document.querySelector('[data-canvas]').scrollIntoView({ block: 'center' })`
    );
    await sleep(400);
    const rect = JSON.parse(
      await cdp.eval(`
        (() => {
          const r = document.querySelector('[data-canvas]').getBoundingClientRect();
          return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height });
        })()
      `)
    );

    const cursorAt = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved', x, y, button: 'none', buttons: 0,
      });
      await sleep(25);
      return cdp.eval(`document.querySelector('[data-canvas]').style.cursor || ''`);
    };

    // The pendulum hangs off a rotating arm, so its screen position is not
    // fixed — hunt for the grab cursor rather than assuming where it is.
    // The pendulum renders as a thin vertical rod — under 5% of the canvas
    // width — so the x step has to be finer than it is, or the sweep steps
    // straight over it. A few rows are enough given it is tall.
    let hit = null;
    for (const fy of [0.35, 0.5, 0.65]) {
      for (let fx = 0.2; fx <= 0.8 && !hit; fx += 0.02) {
        const x = rect.x + rect.w * fx;
        const y = rect.y + rect.h * fy;
        if ((await cursorAt(x, y)) === 'grab') hit = { x, y };
      }
      if (hit) break;
    }
    check(
      'the pointer can find the pendulum to grab',
      hit !== null,
      'no point on the canvas offered a grab cursor'
    );

    if (hit) {
      const before = await uprightDeg();
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mousePressed', x: hit.x, y: hit.y, button: 'left', clickCount: 1, buttons: 1,
      });
      // Sample DURING the drag: the policy recovers in well under a second, so
      // a before/after comparison can miss the disturbance entirely.
      let peak = before;
      for (let i = 1; i <= 8; i++) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: hit.x + i * 30, y: hit.y - i * 10, button: 'left', buttons: 1,
        });
        await sleep(120);
        peak = Math.max(peak, await uprightDeg());
      }
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: hit.x + 240, y: hit.y - 80, button: 'left', clickCount: 1, buttons: 0,
      });
      // A landed drag swings the pendulum far past the policy's own balancing
      // micro-corrections, which stay within a degree or two.
      check(
        'dragging the pendulum with the pointer disturbs it',
        peak > before + 4,
        `angle from upright peaked at ${peak.toFixed(1)}° from ${before.toFixed(1)}° ` +
          `— is the drag chain intact?`
      );
    }
  }

  const realProblems = problems.filter((p) => {
    // SwiftShader's software renderer complains about ReadPixels stalls; that is
    // an artifact of headless rendering, not a page defect.
    if (/ReadPixels|GL Driver Message|Trying to load the allocator/i.test(p)) return false;
    // Vite's dev server 504s while it re-optimises dependencies, and serves the
    // module graph over paths that do not exist in a build. Run this test
    // against `astro preview` to exercise the real artefact.
    if (/Outdated Optimize Dep|\/@vite\/|\/node_modules\//i.test(p)) return false;
    return true;
  });
  check('the page logged no errors', realProblems.length === 0, realProblems.join('\n       '));

  if (process.env.DEMO_SMOKE_SCREENSHOT) {
    await cdp.eval(
      `document.querySelector('[data-canvas]').scrollIntoView({ block: 'center' })`
    );
    await sleep(600);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(process.env.DEMO_SMOKE_SCREENSHOT, Buffer.from(shot.data, 'base64'));
    console.log(`\nscreenshot → ${process.env.DEMO_SMOKE_SCREENSHOT}`);
  }
} finally {
  await close();
}

console.log(failed() === 0 ? '\nall checks passed' : `\n${failed()} check(s) failed`);
process.exit(failed() === 0 ? 0 : 1);
