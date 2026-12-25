/**
 * Turns the lows down ahead of the chord check when they drown the rest. A phone heard 80-110 Hz 26 dB louder against the middle than a
 * laptop did from the same guitar, and right chords were refused for it. The cut starts at none unless told otherwise, follows the playing slowly and stops once
 * the lows are `CEILING_DB` from the middle. That is common: it passed 6 dB in 8 of 36 GuitarSet recordings.
 * Learning it takes seconds of playing, so a listener that opens for one strum should start from the cut the last one reached (`start`).
 */
const CEILING_DB = -3, MOST_CUT_DB = 24, CORNER_HZ = 170, EASE_SEC = 3;
/** The two bands compared: from the first bin given up to `SPLIT_HZ`, and from there to `TOP_HZ`. */
const SPLIT_HZ = 180, TOP_HZ = 700;
/** One odd frame (a thump, a lone high note) counts for this much at most. */
const MOST_OVER_DB = 20;

export class LowCut {
  private cut = 0;
  // A low shelf (RBJ cookbook, slope 1), direct form I so a changing cut doesn't click.
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private x1 = 0; private x2 = 0; private y1 = 0; private y2 = 0;

  private readonly fs: number;

  constructor(fs: number, start = 0) {
    this.fs = fs;
    if (start > 0) this.set(Math.min(MOST_CUT_DB, start));
  }

  /** The cut in use, dB. */
  get db(): number { return this.cut; }

  sample(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }

  /** Follow one sounding frame, already cut: the levels of its bins, `binHz` apart, from bin `from` up. `sec` is the time since the last frame. */
  follow(mag: ArrayLike<number>, from: number, binHz: number, sec: number): void {
    let low = 1e-12, mid = 1e-12;
    for (let k = from; k * binHz < TOP_HZ; k++) {
      const p = mag[k]! * mag[k]!;
      if (k * binHz < SPLIT_HZ) low += p; else mid += p;
    }
    const over = Math.max(-MOST_OVER_DB, Math.min(MOST_OVER_DB, 10 * Math.log10(low / mid) - CEILING_DB));
    const cut = Math.max(0, Math.min(MOST_CUT_DB, this.cut + (over * sec) / EASE_SEC));
    if (cut !== this.cut) this.set(cut);
  }

  private set(cut: number): void {
    this.cut = cut;
    const A = 10 ** (-cut / 40), w = (2 * Math.PI * CORNER_HZ) / this.fs, c = Math.cos(w), q = 2 * Math.sqrt(A) * (Math.sin(w) / 2) * Math.SQRT2;
    const a0 = A + 1 + (A - 1) * c + q;
    this.b0 = (A * (A + 1 - (A - 1) * c + q)) / a0;
    this.b1 = (2 * A * (A - 1 - (A + 1) * c)) / a0;
    this.b2 = (A * (A + 1 - (A - 1) * c - q)) / a0;
    this.a1 = (-2 * (A - 1 + (A + 1) * c)) / a0;
    this.a2 = (A + 1 + (A - 1) * c - q) / a0;
  }
}
