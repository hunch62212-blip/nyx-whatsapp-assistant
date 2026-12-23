/**
 * "Hey Nyx" heard by several devices at once: only one may answer, the one that heard it clearest.
 * Each device claims the wake with its clarity (how many dB his voice stood above the room) and is told if it won.
 */
export interface Claim { device: string; clarity: number; active?: boolean } // active: it was already talking with him
const WINDOW_MS = 1000;       // how long the first device waits for the others
const SAME_WAKE_MS = 4000;    // a claim this soon after a decision is about the same "hey Nyx"
const LISTENING_MS = 90_000;  // a device that checked in this recently is expected to claim too
const PHONE_MS = 24 * 3600_000; // the phone doesn't check in (battery): expected if it claimed in the last day

export class WakeElection {
  private seen = new Map<string, number>();
  private open: { claims: Claim[]; done: ((winner: string) => void)[]; timer: NodeJS.Timeout } | undefined;
  private last: { winner: string; at: number } | undefined;
  constructor(private log: (claims: Claim[], winner: string) => void = () => {}) {}

  /** A device says it is listening (or, with false, that it stopped). */
  here(device: string, listening = true) { listening ? this.seen.set(device, Date.now() + LISTENING_MS) : this.seen.delete(device); }

  claim(c: Claim): Promise<boolean> {
    this.seen.set(c.device, Date.now() + (c.device === "phone" ? PHONE_MS : LISTENING_MS));
    if (!this.open && this.last && Date.now() - this.last.at < SAME_WAKE_MS) return Promise.resolve(c.device === this.last.winner);
    return new Promise((resolve) => {
      this.open ??= { claims: [], done: [], timer: setTimeout(() => this.decide(), WINDOW_MS) };
      this.open.claims = [...this.open.claims.filter((x) => x.device !== c.device), c];
      this.open.done.push((winner) => resolve(winner === c.device));
      const waiting = [...this.seen].some(([d, until]) => until > Date.now() && !this.open!.claims.some((x) => x.device === d));
      if (c.active || !waiting) this.decide();
    });
  }

  private decide() {
    const o = this.open;
    if (!o) return;
    this.open = undefined;
    clearTimeout(o.timer);
    const best = [...o.claims].sort((a, b) => Number(!!b.active) - Number(!!a.active) || b.clarity - a.clarity)[0];
    this.last = { winner: best.device, at: Date.now() };
    this.log(o.claims, best.device);
    for (const f of o.done) f(best.device);
  }
}

export function parseClaim(d: any): Claim | undefined {
  const device = typeof d?.device === "string" ? d.device.trim().slice(0, 40) : "";
  const clarity = Number(d?.clarity);
  return device ? { device, clarity: Number.isFinite(clarity) ? clarity : 0, active: d.active === true } : undefined;
}
