/**
 * Wires that hang, bend and rest on things. Each is a chain of points pulled
 * about by its ends (position based dynamics, small steps), and it can be drawn
 * towards the place it was laid in.
 */
import { Quaternion, Vector3 } from 'three';
import type { Pose } from './timeline.ts';

/** A solid block that ropes rest on, in the frame of `part`. */
export interface Block {
  part: string;
  min: [number, number, number];
  max: [number, number, number];
  not?: string[];
  /** A wall that is open at the top: a wire that would run through it goes over it. */
  rim?: boolean;
  /** A loose plate: a wire that would run through it goes round its nearest edge. */
  plate?: boolean;
  /** It is only there from this moment on. */
  since?: number;
}
interface Live extends Block {
  /** Pose at the start and the end of the frame, and now. */
  p0: Vector3; q0: Quaternion; p1: Vector3; q1: Quaternion;
  p: Vector3; q: Quaternion; iq: Quaternion; c: Vector3; mid: Vector3; far: number;
  /** The axis a thin plate is thin along, or -1. */
  thin: number;
}

const G = 9810;

export class Rope {
  readonly n: number;
  readonly x: Float64Array;
  readonly was: Float64Array;
  /** Where each point is drawn to, and how strongly (0 free, 1 fixed there). */
  readonly aim: Float64Array;
  readonly pull: Float64Array;
  /** 1 where it lies in its place in the rig, which is known to be clear. */
  readonly laid: Uint8Array;
  /** How easily each point gives way to its neighbours: not at all where it is held. */
  private readonly give: Float64Array;
  readonly gap: number;
  readonly far: Float64Array;
  readonly far2: Float64Array;
  /** Ends: position, direction, and how firmly they are held. */
  readonly a = { p: new Vector3(), d: new Vector3(1, 0, 0), hold: 1, r: 0 };
  readonly b = { p: new Vector3(), d: new Vector3(1, 0, 0), hold: 1, r: 0 };
  private readonly a0 = new Vector3();
  private readonly b0 = new Vector3();
  awake = 0;

  readonly id: string;
  readonly home: Float64Array;
  readonly r: number;
  readonly stiff: number;

  constructor(id: string, home: Float64Array, r: number, stiff: number) {
    this.id = id;
    this.home = home;
    this.r = r;
    this.stiff = stiff;
    this.n = home.length / 3;
    this.x = home.slice();
    this.was = home.slice();
    this.aim = home.slice();
    this.pull = new Float64Array(this.n);
    this.laid = new Uint8Array(this.n);
    this.give = new Float64Array(this.n).fill(1);
    const d = (i: number, j: number) => Math.hypot(home[3 * i] - home[3 * j], home[3 * i + 1] - home[3 * j + 1], home[3 * i + 2] - home[3 * j + 2]);
    let L = 0;
    for (let i = 1; i < this.n; i++) L += d(i, i - 1);
    this.gap = L / (this.n - 1);
    this.far = new Float64Array(this.n);
    this.far2 = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) {
      if (i > 0 && i < this.n - 1) this.far[i] = d(i - 1, i + 1);
      if (i > 1 && i < this.n - 2) this.far2[i] = d(i - 2, i + 2);
    }
  }

  /** Put it where it is drawn to, at rest. */
  reset(): void {
    this.x.set(this.aim);
    this.was.set(this.aim);
    this.a0.copy(this.a.p);
    this.b0.copy(this.b.p);
  }

  /** The ends as they were before this frame, for the steps in between. */
  begin(): void {
    const { give, pull, n, a, b } = this;
    this.awake = 1;
    for (let i = 0; i < n; i++) give[i] = Math.max(0.01, 1 - pull[i]);
    for (const i of [0, 1]) { give[i] *= 1 - a.hold; give[n - 1 - i] *= 1 - b.hold; }
  }
  end(): void { this.a0.copy(this.a.p); this.b0.copy(this.b.p); }
  /** An end is taken hold of where it lies. */
  take(e: 'a' | 'b', p: Vector3): void { (e === 'a' ? this.a0 : this.b0).copy(p); }

  predict(h: number): void {
    const { x, was, n } = this, drag = Math.exp(-h * 5);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        const j = 3 * i + k, v = Math.max(-2.2, Math.min(2.2, (x[j] - was[j]) * drag));
        was[j] = x[j];
        x[j] += v;
      }
      x[3 * i + 2] -= G * h * h;
    }
  }

  private pair(i: number, j: number, rest: number, k: number, only: 0 | 1): void {
    const { x, give } = this, gi = give[i], gj = give[j], g = gi + gj;
    if (g < 1e-6) return;
    const dx = x[3 * j] - x[3 * i], dy = x[3 * j + 1] - x[3 * i + 1], dz = x[3 * j + 2] - x[3 * i + 2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9;
    if (only === 1 && d >= rest) return;
    const f = (k * (d - rest)) / d / g, fi = f * gi, fj = f * gj;
    x[3 * i] += dx * fi; x[3 * i + 1] += dy * fi; x[3 * i + 2] += dz * fi;
    x[3 * j] -= dx * fj; x[3 * j + 1] -= dy * fj; x[3 * j + 2] -= dz * fj;
  }

  /** `s` runs 0 to 1 through the frame. */
  constrain(h: number, s: number): void {
    const { n, gap, pull, aim, x } = this, soft = this.stiff;
    this.ends(s);
    for (let i = 1; i < n - 1; i++) {
      const m = pull[i] * pull[i];
      this.pair(i - 1, i + 1, 1.985 * gap * (1 - m) + this.far[i] * m, soft, 1);
      this.pair(i - 1, i + 1, 1.9 * gap * (1 - m) + Math.min(1.9 * gap, this.far[i]) * m, 1, 1);      // no wire kinks sharper than this
    }
    for (let i = 4; i < n - 4; i++) if (pull[i] < 0.3) this.pair(i - 4, i + 4, 6.6 * gap, soft * 0.5, 1);
    for (let i = 2; i < n - 2; i++) {
      const m = pull[i] * pull[i];
      this.pair(i - 2, i + 2, 3.86 * gap * (1 - m) + this.far2[i] * m, soft * 0.8, 1);
    }
    for (let i = 1; i < n; i++) this.pair(i - 1, i, gap, 1, 0);
    for (let i = n - 1; i > 0; i--) this.pair(i - 1, i, gap, 1, 0);
    for (let i = 0; i < n; i++) {
      const w = pull[i];
      if (w <= 0) continue;
      const k = w >= 0.999 ? 1 : 1 - Math.exp(-h * 90 * w * w / (1.02 - w));
      for (let c = 0; c < 3; c++) x[3 * i + c] += (aim[3 * i + c] - x[3 * i + c]) * k;
    }
    this.ends(s);
  }

  /** Longest piece between two points, as a share of what it should be. */
  get strain(): number {
    const { x, n } = this;
    let m = 0;
    for (let j = 3; j < 3 * n; j += 3) { const a = x[j] - x[j - 3], b = x[j + 1] - x[j - 2], c = x[j + 2] - x[j - 1]; m = Math.max(m, a * a + b * b + c * c); }
    return Math.sqrt(m) / this.gap;
  }
  /** Take up what is stretched. */
  tighten(s: number): void {
    const { n, gap } = this;
    for (let i = n - 1; i > 0; i--) this.pair(i - 1, i, gap, 1, 0);
    for (let i = 1; i < n; i++) this.pair(i - 1, i, gap, 1, 0);
    this.ends(s);
  }

  private ends(s: number): void {
    const { x, n, gap } = this;
    const put = (i: number, p0: Vector3, p1: Vector3, d: Vector3, off: number, w: number) => {
      if (w <= 0) return;
      const k = w >= 0.999 ? 1 : w * 0.12;
      const px = p0.x + (p1.x - p0.x) * s + d.x * off, py = p0.y + (p1.y - p0.y) * s + d.y * off, pz = p0.z + (p1.z - p0.z) * s + d.z * off;
      x[3 * i] += (px - x[3 * i]) * k; x[3 * i + 1] += (py - x[3 * i + 1]) * k; x[3 * i + 2] += (pz - x[3 * i + 2]) * k;
    };
    put(0, this.a0, this.a.p, this.a.d, 0, this.a.hold);
    put(1, this.a0, this.a.p, this.a.d, gap, this.a.hold);
    put(n - 1, this.b0, this.b.p, this.b.d, 0, this.b.hold);
    put(n - 2, this.b0, this.b.p, this.b.d, gap, this.b.hold);
  }
}

const vec = new Vector3(), old = new Vector3();

export class Ropes {
  readonly all: Rope[] = [];
  private live: Live[] = [];
  /** A hole that a rope runs through and can slide in: it crosses height z at p. */
  ring: { rope: string; p: Vector3; k: number; z: number } | null = null;

  /** Solid blocks where they are now. Within a frame they travel there from where they were. */
  solids(blocks: readonly Block[], at: (part: string) => Pose, jump = false): void {
    const fresh = jump || this.live.length !== blocks.length;
    this.live = blocks.map((b, i) => {
      const o = at(b.part), was = this.live[i];
      const c = new Vector3((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      const e = [0, 1, 2].map((k) => b.max[k] - b.min[k]), least = Math.min(...e), thin = least < 4.2 ? e.indexOf(least) : -1;
      return { ...b, p0: fresh ? o.p : was.p1, q0: fresh ? o.q : was.q1, p1: o.p, q1: o.q, p: o.p.clone(), q: o.q.clone(), iq: new Quaternion(), c, mid: new Vector3(), far: Math.hypot(...e) / 2, thin };
    });
    this.carry(1);
  }
  private carry(s: number): void {
    for (const b of this.live) {
      b.p.lerpVectors(b.p0, b.p1, s);
      b.q.slerpQuaternions(b.q0, b.q1, s);
      b.iq.copy(b.q).invert();
      b.mid.copy(b.c).applyQuaternion(b.q).add(b.p);
    }
  }

  step(dt: number, steps: number): void {
    const h = dt / steps;
    for (const r of this.all) r.begin();
    for (let s = 1; s <= steps; s++) {
      this.carry(s / steps);
      for (const r of this.all) {
        r.predict(h);
        r.constrain(h, s / steps);
        this.touch(r);
        for (let k = 0; k < 4 && r.strain > 1.05; k++) { r.tighten(s / steps); this.touch(r); }
        if (this.ring?.rope === r.id) this.through(r);
      }
      if (s % 2 === 0) this.apart();
    }
    for (const r of this.all) r.end();
  }

  private through(r: Rope): void {
    const { p, k, z } = this.ring!, { x, n } = r;
    for (let i = n - 4; i > 2; i--) {
      const a = x[3 * i + 2], b = x[3 * i + 5];
      if (a > z || b <= z) continue;
      const f = (z - a) / (b - a), dx = p.x - (x[3 * i] + (x[3 * i + 3] - x[3 * i]) * f), dy = p.y - (x[3 * i + 1] + (x[3 * i + 4] - x[3 * i + 1]) * f);
      for (const j of [i, i + 1]) { x[3 * j] += dx * k; x[3 * j + 1] += dy * k; }
      return;
    }
  }

  /** Out of the bench and the blocks, with some grip where they touch. */
  private touch(r: Rope): void {
    const { x, was, n, laid } = r, rub = 0.35, from = r.a.hold > 0.5 ? 2 : 0, to = r.b.hold > 0.5 ? n - 2 : n;
    let lx = 1e9, ly = 1e9, lz = 1e9, hx = -1e9, hy = -1e9, hz = -1e9;
    for (let j = 0; j < 3 * n; j += 3) {
      if (x[j] < lx) lx = x[j]; if (x[j] > hx) hx = x[j];
      if (x[j + 1] < ly) ly = x[j + 1]; if (x[j + 1] > hy) hy = x[j + 1];
      if (x[j + 2] < lz) lz = x[j + 2]; if (x[j + 2] > hz) hz = x[j + 2];
    }
    const cx = (lx + hx) / 2, cy = (ly + hy) / 2, cz = (lz + hz) / 2, size = Math.hypot(hx - lx, hy - ly, hz - lz) / 2 + 3;
    const near = this.live.filter((b) => !b.not?.includes(r.id) && Math.hypot(cx - b.mid.x, cy - b.mid.y, cz - b.mid.z) < size + b.far + r.r);
    for (let i = from; i < to; i++) {
      if (laid[i]) continue;
      const j = 3 * i;
      let thick = Math.max(r.r, i < 2 ? r.a.r : i > n - 3 ? r.b.r : 0);
      if (x[j + 2] < thick) {
        x[j + 2] = thick;
        x[j] += (was[j] - x[j]) * rub;
        x[j + 1] += (was[j + 1] - x[j + 1]) * rub;
      }
      thick += 0.4;                                         // room for the straight line to the next point
      for (const b of near) {
        const dx = x[j] - b.mid.x, dy = x[j + 1] - b.mid.y, dz = x[j + 2] - b.mid.z, f = b.far + thick;
        if (dx * dx + dy * dy + dz * dz > f * f) continue;
        vec.set(x[j], x[j + 1], x[j + 2]).sub(b.p).applyQuaternion(b.iq);
        old.set(was[j], was[j + 1], was[j + 2]).sub(b.p).applyQuaternion(b.iq);
        const k = b.thin;
        let push = -1, by = 0;
        if (k >= 0) {
          // a thin plate: back to the side it came from, even if it is already through
          const u = (k + 1) % 3, v = (k + 2) % 3, o = old.getComponent(k) - b.c.getComponent(k), y = vec.getComponent(k) - b.c.getComponent(k);
          const inside = (q: Vector3) => q.getComponent(u) > b.min[u] - thick * 0.7 && q.getComponent(u) < b.max[u] + thick * 0.7 && q.getComponent(v) > b.min[v] - thick * 0.7 && q.getComponent(v) < b.max[v] + thick * 0.7;
          const half = (b.max[k] - b.min[k]) / 2 + thick, over = b.max[2] - vec.z;
          // pulled hard against the top of a wall it slides over it
          if (b.rim && over < 6 && over > -thick && inside(vec) && (Math.abs(y) < half - thick || o * y < 0)) { push = 2; by = Math.min(over + thick, 3); }
          else
          if (inside(vec) && inside(old) && (Math.abs(y) < half || o * y < 0)) { push = k; by = (o >= 0 ? half : -half) - y; }
        }
        if (push < 0) {
          const e = [vec.x - b.min[0] + thick, b.max[0] + thick - vec.x, vec.y - b.min[1] + thick, b.max[1] + thick - vec.y, vec.z - b.min[2] + thick, b.max[2] + thick - vec.z];
          let m = 0;
          for (let q = 1; q < 6; q++) if (e[q] < e[m]) m = q;
          if (e[m] <= 0) continue;
          push = m >> 1;
          by = m % 2 ? e[m] : -e[m];
        }
        vec.setComponent(push, vec.getComponent(push) + by).applyQuaternion(b.q).add(b.p);
        x[j] = vec.x + (was[j] - x[j]) * rub * 0.4;
        x[j + 1] = vec.y + (was[j + 1] - x[j + 1]) * rub * 0.4;
        x[j + 2] = vec.z;
      }
    }
    // nor may it cut through between two points: round the nearest edge of a plate ...
    for (const b of near) {
      if (!b.plate) continue;
      const k = b.thin, u = (k + 1) % 3, v = (k + 2) % 3;
      for (let i = Math.max(1, from); i < to - 2; i++) {
        if (laid[i] && laid[i + 1]) continue;
        const j = 3 * i;
        vec.set(x[j], x[j + 1], x[j + 2]).sub(b.p).applyQuaternion(b.iq);
        old.set(x[j + 3], x[j + 4], x[j + 5]).sub(b.p).applyQuaternion(b.iq);
        const a = vec.getComponent(k) - b.c.getComponent(k), c = old.getComponent(k) - b.c.getComponent(k);
        if (a * c >= 0) continue;
        const f = a / (a - c), l = vec.getComponent(u) + (old.getComponent(u) - vec.getComponent(u)) * f, m = vec.getComponent(v) + (old.getComponent(v) - vec.getComponent(v)) * f;
        const e = [l - b.min[u], b.max[u] - l, m - b.min[v], b.max[v] - m], g = Math.min(...e);
        if (g <= 0) continue;
        const w = e.indexOf(g), by = Math.min(g + r.r, 4) * (w % 2 ? 1 : -1);
        vec.set(0, 0, 0).setComponent(w < 2 ? u : v, by).applyQuaternion(b.q);
        for (const h of [j, j + 3]) for (let n3 = 0; n3 < 3; n3++) { x[h + n3] += vec.getComponent(n3); was[h + n3] += vec.getComponent(n3); }
      }
    }
    // ... and over the rim of a wall
    for (const b of near) {
      if (!b.rim) continue;
      const k = b.thin, u = k === 0 ? 1 : 0;
      for (let i = Math.max(1, from); i < to - 2; i++) {
        if (laid[i] && laid[i + 1]) continue;
        const j = 3 * i;
        vec.set(x[j], x[j + 1], x[j + 2]).sub(b.p).applyQuaternion(b.iq);
        old.set(x[j + 3], x[j + 4], x[j + 5]).sub(b.p).applyQuaternion(b.iq);
        const a = vec.getComponent(k) - b.c.getComponent(k), c = old.getComponent(k) - b.c.getComponent(k);
        if (a * c >= 0) continue;
        const f = a / (a - c), z = vec.z + (old.z - vec.z) * f, l = vec.getComponent(u) + (old.getComponent(u) - vec.getComponent(u)) * f, up = b.max[2] + r.r - z;
        if (up <= 0 || z < b.min[2] || l < b.min[u] || l > b.max[u]) continue;
        const by = Math.min(up, 6);
        for (const h of [j + 2, j + 5]) { x[h] += by; was[h] += by; }
      }
    }
  }

  /** Ropes do not pass through each other. */
  private apart(): void {
    const box = this.all.map((r) => {
      const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
      for (let i = 0; i < r.n; i++) for (let c = 0; c < 3; c++) { const q = r.x[3 * i + c]; if (q < b[c]) b[c] = q; if (q > b[c + 3]) b[c + 3] = q; }
      return b;
    });
    for (let p = 0; p < this.all.length; p++) {
      for (let q = p + 1; q < this.all.length; q++) {
        const R = this.all[p], S = this.all[q], need = R.r + S.r, A = box[p], B = box[q];
        if (A[0] > B[3] + need || B[0] > A[3] + need || A[1] > B[4] + need || B[1] > A[4] + need || A[2] > B[5] + need || B[2] > A[5] + need) continue;
        for (let i = 2; i < R.n - 2; i++) {
          const x = R.x[3 * i], y = R.x[3 * i + 1], z = R.x[3 * i + 2];
          if (x < B[0] - need || x > B[3] + need || y < B[1] - need || y > B[4] + need || z < B[2] - need || z > B[5] + need) continue;
          for (let j = 2; j < S.n - 2; j++) {
            const dx = S.x[3 * j] - x, dy = S.x[3 * j + 1] - y, dz = S.x[3 * j + 2] - z, d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= need * need || d2 < 1e-12) continue;
            const wi = 1 - R.pull[i], wj = 1 - S.pull[j], w = wi + wj;
            if (w < 0.15) continue;
            const d = Math.sqrt(d2), f = (need - d) / d / w;
            R.x[3 * i] -= dx * f * wi; R.x[3 * i + 1] -= dy * f * wi; R.x[3 * i + 2] -= dz * f * wi;
            S.x[3 * j] += dx * f * wj; S.x[3 * j + 1] += dy * f * wj; S.x[3 * j + 2] += dz * f * wj;
          }
        }
      }
    }
  }
}
