/** The encoder cable: four twisted wires that move from one stage of the build to the next. */
import { BufferAttribute, BufferGeometry, Matrix4, Vector3 } from 'three';

/** Length of the cable, mm. */
const LENGTH = 250;

export type LoomPose = 'bench' | 'out' | 'lid' | 'home';
const SIDES = 7;
const TIP = 0.985;

const ease = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How far the cable is carried along by the board, the lid and the arm. */
export interface LoomPull {
  board: Vector3;
  lid: Vector3;
  arm: Vector3;
  /** Arm turned about the motor axis, radians. */
  turn: number;
}

export class LoomWire {
  readonly geometry = new BufferGeometry();
  private readonly pos: Float32Array;
  private readonly nor: Float32Array;
  private readonly line: Float32Array;

  constructor(private readonly poses: Record<LoomPose, Float32Array>, private readonly radius: number) {
    const n = poses.home.length / 3;
    const verts = n * (SIDES + 1);
    this.pos = new Float32Array(verts * 3);
    this.nor = new Float32Array(verts * 3);
    this.line = new Float32Array(n * 3);
    const uv = new Float32Array(verts * 2);
    const index: number[] = [];
    const skin: number[] = [];
    for (let i = 0; i < n; i++) {
      for (let k = 0; k <= SIDES; k++) {
        const v = i * (SIDES + 1) + k;
        uv[v * 2] = i / (n - 1);
        uv[v * 2 + 1] = k / SIDES;
        if (i < n - 1 && k < SIDES) {
          const a = v, b = v + 1, c = v + SIDES + 1, d = c + 1;
          (i / (n - 1) < TIP ? index : skin).push(a, b, c, b, d, c);
        }
      }
    }
    const g = this.geometry;
    g.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(35048));
    g.setAttribute('normal', new BufferAttribute(this.nor, 3).setUsage(35048));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex([...index, ...skin]);
    g.addGroup(0, index.length, 0);
    g.addGroup(index.length, skin.length, 1);
  }

  update(from: LoomPose, to: LoomPose, mix: number, pull: LoomPull): void {
    const A = this.poses[from], B = this.poses[to], P = this.line, n = P.length / 3;
    const inLid = (from === 'lid' ? 1 - mix : 0) + (to === 'lid' ? mix : 0);
    const inArm = (from === 'home' ? 1 - mix : 0) + (to === 'home' ? mix : 0);
    const onBoard = 1 - ((from === 'bench' ? 1 - mix : 0) + (to === 'bench' ? mix : 0));
    // A raised board pushes its cable along the way it already takes; the free end gets shorter.
    const push = (onBoard * Math.max(0, pull.board.z)) / LENGTH;
    for (let i = 0; i < n; i++) {
      const u = i / (n - 1);
      const leave = ease(0.02, 0.24, u);
      const wBoard = 1 - leave * onBoard;
      const v = Math.min(1, u + push * leave * (1 - ease(0.55, 1, u))) * (n - 1);
      const j = Math.min(n - 2, Math.floor(v)), f = v - j;
      const at = (Q: Float32Array, k: number) => Q[j * 3 + k] + (Q[j * 3 + 3 + k] - Q[j * 3 + k]) * f;
      const wLid = ease(0.2, 0.34, u) * inLid + ease(0.2, 0.3, u) * (1 - ease(0.36, 0.44, u)) * inArm;
      const wArm = ease(0.5, 0.66, u) * inArm;
      let x = at(A, 0) + (at(B, 0) - at(A, 0)) * mix;
      let y = at(A, 1) + (at(B, 1) - at(A, 1)) * mix;
      let z = at(A, 2) + (at(B, 2) - at(A, 2)) * mix;
      if (pull.turn && wArm > 0) {
        const c = Math.cos(pull.turn * wArm), s = Math.sin(pull.turn * wArm), x0 = x;
        x = c * x0 - s * y;
        y = s * x0 + c * y;
      }
      x += pull.board.x * wBoard + pull.lid.x * wLid + pull.arm.x * wArm;
      y += pull.board.y * wBoard + pull.lid.y * wLid + pull.arm.y * wArm;
      z += pull.board.z * wBoard + pull.lid.z * wLid + pull.arm.z * wArm;
      P[i * 3] = x; P[i * 3 + 1] = y; P[i * 3 + 2] = z;
    }
    this.sweep();
  }

  private sweep(): void {
    const { line: P, pos, nor, radius: r } = this;
    const n = P.length / 3;
    let ax = 0, ay = 0, az = 0, first = true;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1) * 3, b = Math.min(n - 1, i + 1) * 3;
      let tx = P[b] - P[a], ty = P[b + 1] - P[a + 1], tz = P[b + 2] - P[a + 2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      if (first) {
        if (Math.abs(tz) < 0.9) { ax = 0; ay = 0; az = 1; } else { ax = 1; ay = 0; az = 0; }
        first = false;
      }
      const d = ax * tx + ay * ty + az * tz;
      ax -= d * tx; ay -= d * ty; az -= d * tz;
      const al = Math.hypot(ax, ay, az) || 1;
      ax /= al; ay /= al; az /= al;
      const bx = ty * az - tz * ay, by = tz * ax - tx * az, bz = tx * ay - ty * ax;
      const rr = i / (n - 1) >= TIP ? r * 0.55 : r;
      for (let k = 0; k <= SIDES; k++) {
        const f = (k / SIDES) * Math.PI * 2, c = Math.cos(f), s = Math.sin(f);
        const nx = ax * c + bx * s, ny = ay * c + by * s, nz = az * c + bz * s;
        const v = (i * (SIDES + 1) + k) * 3;
        nor[v] = nx; nor[v + 1] = ny; nor[v + 2] = nz;
        pos[v] = P[i * 3] + nx * rr; pos[v + 1] = P[i * 3 + 1] + ny * rr; pos[v + 2] = P[i * 3 + 2] + nz * rr;
      }
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.normal.needsUpdate = true;
  }
}

export const identity = new Matrix4();
