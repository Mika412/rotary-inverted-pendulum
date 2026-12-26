/**
 * Everything the assembly guide does in the DOM. The markup is rendered by
 * `AssemblyGuide.astro`; this wires it to the 3D stage, which is imported
 * dynamically so three.js loads only here.
 */
import { PARTS } from './parts.ts';
import { hole, STEPS, stepIndex } from './steps.ts';
import { renderText } from './text.ts';
import { textFor, type Driver, type Label, type Vec3 } from './types.ts';
import type { Stage } from './scene.ts';

const STORE = 'assembly-driver';
const isDriver = (v: unknown): v is Driver => v === 'drv8825' || v === 'tmc2209';
const hashStep = () => (location.hash.startsWith('#step-') ? stepIndex(location.hash.slice(6)) : -1);

function chooseDriver(): Driver {
  const query = new URLSearchParams(location.search).get('driver');
  if (isDriver(query)) return query;
  try {
    const stored = localStorage.getItem(STORE);
    if (isDriver(stored)) return stored;
  } catch {
    /* storage blocked */
  }
  return 'drv8825';
}

type Box = { x: number; y: number; w: number; h: number };
const overlaps = (a: Box, b: Box, pad = 6) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

interface Tag {
  label: Label;
  el: HTMLElement;
  line: SVGLineElement;
  dot: SVGCircleElement;
  w: number;
  h: number;
  side?: 'left' | 'right';
  dy?: number;
}

export function mountGuide(root: HTMLElement): void {
  if (root.dataset.mounted) return;
  root.dataset.mounted = 'true';

  const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const $$ = <T extends Element = HTMLElement>(sel: string) => [...root.querySelectorAll<T>(sel)];
  const base = root.dataset.base ?? '/';
  const stageEl = $('[data-stage]');
  const canvas = $<HTMLCanvasElement>('[data-canvas]');
  const sheet = $('[data-sheet]');
  const bar = $('[data-bar]');
  const top = $('[data-top]');
  const panels = $$('[data-panel]');
  const segments = $$<HTMLAnchorElement>('[data-segment]');
  const prev = $<HTMLButtonElement>('[data-prev]');
  const next = $<HTMLButtonElement>('[data-next]');
  const nextLong = $('[data-next-long]');
  const onward = $('[data-onward]');
  const inside = $<HTMLButtonElement>('[data-inside]');
  const live = $('[data-live]');
  const lines = $<SVGSVGElement>('[data-lines]');
  const tagBox = $('[data-tags]');
  const card = $('[data-card]');

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const phone = matchMedia('(max-width: 899px)');
  const listeners = new AbortController();
  const { signal } = listeners;

  let driver = chooseDriver();
  let current = Math.max(0, hashStep());
  let stage: Stage | null = null;
  let playing = true;
  let turn = 0;
  let tags: Tag[] = [];
  let marks: { at: Vec3; dot: SVGCircleElement }[] = [];
  let pinned: HTMLButtonElement | null = null;
  let obstacles: Box[] = [];
  let size = { w: 0, h: 0 };
  let inset = { top: 0, right: 0, bottom: 0, left: 0 };
  let disposed = false;

  const theme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const setPlaying = (on: boolean) => {
    playing = on;
    root.dataset.playing = String(on);
    if (on) tagBox.parentElement!.hidden = true;
  };

  /* Stage geometry, read on resize and step changes, not on every frame. */
  function measure() {
    const s = stageEl.getBoundingClientRect();
    const rel = (el: Element): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height };
    };
    size = { w: s.width, h: s.height };
    const controls = [...top.children].map(rel);
    const covered = phone.matches ? sheet : bar;
    const cover = rel(covered);
    inset = {
      top: Math.max(0, ...controls.map((c) => c.y + c.h)),
      right: 0,
      bottom: clamp(s.height - cover.y, 0, s.height),
      left: 0,
    };
    obstacles = controls;
    stage?.setInset(inset);
    for (const tag of tags) {
      tag.side = tag.dy = undefined;
    }
    sizeTags();
    layout();
  }

  function sizeTags() {
    const box = tagBox.parentElement!;
    const was = box.hidden;
    box.hidden = false;
    for (const tag of tags) {
      tag.el.style.display = '';
      tag.w = tag.el.offsetWidth;
      tag.h = tag.el.offsetHeight;
    }
    box.hidden = was;
  }

  function buildTags() {
    tagBox.replaceChildren();
    lines.replaceChildren();
    const all = STEPS[current].labels ?? [];
    tags = all.slice(0, phone.matches ? 2 : all.length).map((label) => {
      const el = document.createElement('div');
      el.className = 'asm-tag';
      el.innerHTML = renderText(textFor(label.text, driver), base);
      tagBox.append(el);
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', '4.5');
      lines.append(line, dot);
      return { label, el, line, dot, w: 0, h: 0 };
    });
    sizeTags();
  }

  function layout() {
    if (!stage || playing) return;
    tagBox.parentElement!.hidden = false;
    for (const { at, dot } of marks) {
      const p = stage.project({ at, on: 'protoboard' });
      dot.setAttribute('cx', String(p.x));
      dot.setAttribute('cy', String(p.y));
    }
    const points = tags.map((t) => stage!.project(t.label));
    const shown = points.map(
      (p) => p.visible && p.x >= 0 && p.x <= size.w && p.y >= inset.top && p.y <= size.h - inset.bottom
    );
    const taken: Box[] = [...obstacles];
    points.forEach((p, i) => shown[i] && taken.push({ x: p.x - 6, y: p.y - 6, w: 12, h: 12 }));
    const gap = phone.matches ? 24 : 88;
    tags.forEach((tag, i) => {
      const p = points[i];
      let place: Box | undefined;
      if (shown[i]) {
        // Away from the middle of the picture, where the model is, if there is room.
        const outward = p.x >= size.w / 2 ? 'right' : 'left';
        const room = (outward === 'right' ? size.w - p.x : p.x) >= gap + tag.w + 8;
        tag.side ??= room ? outward : outward === 'right' ? 'left' : 'right';
        const x = clamp(tag.side === 'right' ? p.x + gap : p.x - gap - tag.w, 8, size.w - 8 - tag.w);
        const up = p.y < (inset.top + size.h - inset.bottom) / 2 ? -1 : 1;
        const tries = [44, -44, 92, -92, 140, -140].map((dy) => dy * up);
        if (tag.dy !== undefined) tries.unshift(tag.dy);
        for (const dy of tries) {
          const y = clamp(p.y + dy - tag.h / 2, 8, size.h - inset.bottom - tag.h - 8);
          const box = { x, y, w: tag.w, h: tag.h };
          if (!taken.some((other) => overlaps(box, other))) {
            place = box;
            tag.dy = dy;
            break;
          }
        }
      }
      tag.el.style.display = place ? '' : 'none';
      tag.line.style.display = tag.dot.style.display = place ? '' : 'none';
      if (!place) return;
      taken.push(place);
      tag.el.style.transform = `translate(${place.x}px, ${place.y}px)`;
      tag.line.setAttribute('x1', String(p.x));
      tag.line.setAttribute('y1', String(p.y));
      tag.line.setAttribute('x2', String(clamp(p.x, place.x + 8, place.x + place.w - 8)));
      tag.line.setAttribute('y2', String(clamp(p.y, place.y, place.y + place.h)));
      tag.dot.setAttribute('cx', String(p.x));
      tag.dot.setAttribute('cy', String(p.y));
    });
  }

  /* Wiring rows light their pieces up; a tap keeps them lit. */
  function light(row: HTMLButtonElement | null) {
    const holes = row?.dataset.holes?.split(' ') ?? [];
    stage?.highlight(row && !holes.length ? row.dataset.pieces!.split(' ') : null);
    // Solder runs are one piece in the model, so mark their holes instead.
    for (const mark of marks) mark.dot.remove();
    marks = holes.map((address) => {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      dot.setAttribute('r', '6');
      dot.dataset.mark = address;
      lines.append(dot);
      return { at: hole(address, -2.2), dot };
    });
    layout();
  }
  function unpin() {
    pinned?.setAttribute('aria-pressed', 'false');
    pinned = null;
    light(null);
  }
  for (const row of $$<HTMLButtonElement>('[data-pieces]')) {
    row.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && light(row), { signal });
    row.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && light(pinned), { signal });
    row.addEventListener('focus', () => light(row), { signal });
    row.addEventListener('blur', () => light(pinned), { signal });
    row.addEventListener('click', () => {
      const again = pinned === row;
      unpin();
      if (again) return;
      pinned = row;
      row.setAttribute('aria-pressed', 'true');
      light(row);
    }, { signal });
  }

  const closeCard = () => {
    card.hidden = true;
    root.toggleAttribute('data-card-open', false);
  };
  function pick(part: string | null, x: number, y: number) {
    const info = part ? PARTS[part] : undefined;
    if (!info) return closeCard();
    $('[data-card-name]').textContent = info.name;
    $('[data-card-spec]').innerHTML = renderText(info.spec, base);
    card.hidden = false;
    root.toggleAttribute('data-card-open', true);
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const floor = size.h - inset.bottom - 8;
    card.style.left = `${clamp(x + 12, 8, size.w - 8 - w)}px`;
    card.style.top = `${clamp(y + 12 + h > floor ? y - 12 - h : y + 12, inset.top + 8, floor - h)}px`;
  }

  function render(announce: boolean) {
    const step = STEPS[current];
    root.dataset.step = step.id;
    // Hiding the panel that holds the focus would take the arrow keys with it.
    const inside = panels.some((panel, i) => i !== current && panel.contains(document.activeElement));
    panels.forEach((panel, i) => (panel.hidden = i !== current));
    if (inside) (current === STEPS.length - 1 ? prev : next).focus({ preventScroll: true });
    const body = panels[current].querySelector('[data-body]');
    if (body) body.scrollTop = 0;
    segments.forEach((segment, i) => {
      segment.dataset.state = i < current ? 'done' : i === current ? 'current' : 'todo';
      if (i === current) segment.setAttribute('aria-current', 'step');
      else segment.removeAttribute('aria-current');
    });
    for (const chapter of $$('[data-chapter]')) {
      chapter.toggleAttribute('data-active', chapter.dataset.chapter === step.chapter);
    }
    const first = current === 0;
    const last = current === STEPS.length - 1;
    // A button that goes away drops focus to the body, and the arrow keys with it.
    const focused = document.activeElement;
    prev.disabled = false;
    next.hidden = last;
    onward.hidden = !last;
    if (first && focused === prev) next.focus();
    if (last && focused === next) onward.focus();
    if (!last && focused === onward) next.focus();
    prev.disabled = first;
    nextLong.textContent = step.next && !last ? `: ${step.next}` : '';
    if (announce) live.textContent = `Step ${current + 1} of ${STEPS.length}: ${step.title}`;
  }

  async function play(run: () => Promise<void>) {
    const mine = ++turn;
    setPlaying(true);
    try {
      await run();
    } catch (error) {
      fail(error);
      return;
    }
    if (mine !== turn || disposed) return;
    setPlaying(false);
    layout();
  }

  function show(index: number, animate: boolean, announce = true) {
    current = index;
    closeCard();
    unpin();
    render(announce);
    buildTags();
    if (!stage) return;
    // The inset must be right before the stage frames the step, and no tag may show meanwhile.
    setPlaying(true);
    measure();
    void play(() => stage!.go(index, { animate: animate && !reduced.matches }));
  }

  function goTo(index: number) {
    if (index < 0 || index >= STEPS.length || index === current) return;
    history.replaceState(history.state, '', `${location.pathname}${location.search}#step-${STEPS[index].id}`);
    show(index, true);
  }

  function showDriver() {
    root.dataset.driver = driver;
    for (const button of $$('[data-choose]')) {
      button.setAttribute('aria-pressed', String(button.dataset.choose === driver));
    }
  }

  function setDriver(value: Driver) {
    if (value === driver) return;
    driver = value;
    try {
      localStorage.setItem(STORE, value);
    } catch {
      /* storage blocked */
    }
    // A ?driver= in the address would otherwise win again on reload.
    const url = new URL(location.href);
    if (url.searchParams.has('driver')) {
      url.searchParams.set('driver', value);
      history.replaceState(history.state, '', url);
    }
    unpin();
    closeCard();
    showDriver();
    stage?.setDriver(value);
    buildTags();
    measure();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.abort();
    resize.disconnect();
    themes.disconnect();
    stage?.dispose();
  }

  function fail(error: unknown) {
    if (error) console.warn('assembly: 3D view unavailable', error);
    root.dataset.failed = 'true';
    $('[data-failure]').hidden = false;
    dispose();
  }

  prev.addEventListener('click', () => goTo(current - 1), { signal });
  next.addEventListener('click', () => goTo(current + 1), { signal });
  segments.forEach((segment, i) =>
    segment.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      goTo(i);
    }, { signal })
  );
  for (const button of $$('[data-choose]')) {
    button.addEventListener('click', () => setDriver(button.dataset.choose as Driver), { signal });
  }
  inside.addEventListener('click', () => {
    const on = inside.getAttribute('aria-pressed') !== 'true';
    inside.setAttribute('aria-pressed', String(on));
    stage?.setInside(on);
  }, { signal });
  $('[data-replay]').addEventListener('click', () => stage && void play(() => stage!.replay()), { signal });
  $('[data-reset]').addEventListener('click', () => stage?.resetView(), { signal });
  const handle = $('[data-handle]');
  handle.addEventListener('click', () => {
    const open = handle.getAttribute('aria-expanded') !== 'true';
    handle.setAttribute('aria-expanded', String(open));
    root.toggleAttribute('data-folded', !open);
    measure();
  }, { signal });
  root.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if ((e.target as Element).closest('input, textarea, select, [contenteditable]')) return;
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    goTo(current + by);
  }, { signal });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeCard(), { signal });
  window.addEventListener('hashchange', () => {
    const index = hashStep();
    if (index >= 0 && index !== current) show(index, true);
  }, { signal });
  document.addEventListener('astro:before-swap', dispose, { signal });
  phone.addEventListener('change', () => {
    buildTags();
    measure();
  }, { signal });

  const resize = new ResizeObserver(() => measure());
  resize.observe(stageEl);
  resize.observe(sheet);
  const themes = new MutationObserver(() => stage?.setTheme(theme()));
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  showDriver();
  render(false);
  setPlaying(true);

  void (async () => {
    if (!document.createElement('canvas').getContext('webgl2')) return fail(null);
    const progress = $<HTMLProgressElement>('[data-progress]');
    try {
      const { Stage } = await import('./scene.ts');
      if (disposed) return;
      const started = driver;
      const made = new Stage(canvas, {
        base: base.replace(/\/?$/, '/'),
        driver,
        theme: theme(),
        get reducedMotion() { return reduced.matches; },
        onFrame: () => layout(),
        onPick: pick,
        onProgress: (done) => (progress.value = done),
      });
      try {
        await made.load();
      } catch (error) {
        made.dispose();
        throw error;
      }
      if (disposed) return made.dispose();
      stage = made;
      // The reader may have changed things while the model was loading.
      if (driver !== started) made.setDriver(driver);
      made.setTheme(theme());
      made.setInside(inside.getAttribute('aria-pressed') === 'true');
      $('[data-loading]').hidden = true;
      buildTags();
      measure();
      root.dataset.ready = 'true';
      await play(() => made.go(current, { animate: false }));
    } catch (error) {
      fail(error);
    }
  })();
}
