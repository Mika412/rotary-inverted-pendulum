/**
 * The finished rig in motion: the arm turned by hand with the pendulum trailing,
 * or a swing-up that ends balanced. Simple rigid-body physics, not the policy.
 */
export class Toy {
  arm = 0;
  swing = 0;
  private armV = 0;
  private swingV = 0;
  private time = 0;
  private readonly kind: 'sweep' | 'balance';
  constructor(kind: 'sweep' | 'balance') {
    this.kind = kind;
  }

  step(dt: number): void {
    const n = Math.max(1, Math.ceil(dt / 0.002)), h = dt / n;
    for (let i = 0; i < n; i++) {
      this.time += h;
      const g = 9.81 / 0.072, reach = 0.065 / 0.072;
      const th = this.swing, w = this.swingV;
      let a = 0;
      if (this.kind === 'balance') {
        const up = Math.atan2(Math.sin(th - Math.PI), Math.cos(th - Math.PI));
        const energy = 0.5 * w * w - g * (Math.cos(th) + 1);
        if (this.time < 0.6) a = 0;
        else if (Math.abs(up) < 0.42 && Math.abs(w) < 9) a = -520 * up - 46 * w + 16 * this.arm + 17 * this.armV;
        else a = 62 * Math.sign(energy * w * Math.cos(th) || 1) * Math.min(1, Math.abs(energy) / 25) - 26 * this.arm - 2.4 * this.armV;
        a = Math.max(-140, Math.min(140, a));
      } else {
        const target = this.time < 9 ? 1.75 * Math.sin(this.time * 0.9) : 0;
        a = 30 * (target - this.arm) - 11 * this.armV;
      }
      this.armV += a * h;
      this.arm += this.armV * h;
      this.swingV += (-g * Math.sin(th) - reach * a * Math.cos(th) - 0.12 * w) * h;
      this.swing += this.swingV * h;
    }
  }
  get done(): boolean {
    return this.time > (this.kind === 'balance' ? 40 : 16);
  }
  /** Balanced, it stops upright, so that a page left open costs nothing. */
  get holds(): boolean {
    return this.kind === 'balance';
  }
}
