import {
  AxisId,
  AxisStatus,
  MountError,
  POSITION_OFFSET,
  buildCommand,
  decodeHex,
  decodeStatus,
  encodeHex,
  parseReply,
  slewModeData,
  stepPeriod,
} from './protocol';

/** Sends one command and returns the raw reply, or null if nothing came back in time. */
export interface Transport {
  request(payload: string, timeoutMs: number): Promise<string | null>;
}

interface AxisState {
  rate: number; // deg/s we last commanded (0 = stopped)
  reverse: boolean;
}

const AXES: AxisId[] = [1, 2];

// Below this speed a direction change uses an instant stop (snappy joystick);
// above it we decelerate so a fast slew isn't slammed to a halt.
const INSTANT_STOP_BELOW_DEG_S = 0.3;

export class Mount {
  version = '';
  countsPerRev: Record<AxisId, number> = { 1: 0, 2: 0 };
  timerFreq: Record<AxisId, number> = { 1: 0, 2: 0 };
  onError?: (err: Error) => void;

  private lock: Promise<unknown> = Promise.resolve();
  private desired: Record<AxisId, number> = { 1: 0, 2: 0 };
  private applied: Record<AxisId, AxisState> = {
    1: { rate: 0, reverse: false },
    2: { rate: 0, reverse: false },
  };
  private pumping = false;

  constructor(
    private transport: Transport,
    private timeoutMs = 300,
    private retries = 2,
  ) {}

  /** Runs commands one at a time: replies carry no id, so only one may be in flight. */
  private send(cmd: string, axis: 1 | 2 | 3, data = ''): Promise<string> {
    const run = async () => {
      const payload = buildCommand(cmd, axis, data);
      for (let attempt = 0; attempt <= this.retries; attempt++) {
        const reply = await this.transport.request(payload, this.timeoutMs);
        if (reply !== null) return parseReply(reply);
      }
      throw new MountError('El telescopio no responde (¿estás en su Wi-Fi?)');
    };
    const result = this.lock.then(run, run);
    this.lock = result.catch(() => undefined);
    return result;
  }

  async connect(): Promise<void> {
    // Reply chars read as-is, e.g. "0351CF" -> "3.51.CF" (what SynScan shows).
    const v = await this.send('e', 1);
    this.version = v.length >= 6 ? `${parseInt(v.slice(0, 2), 16)}.${v.slice(2, 4)}.${v.slice(4, 6)}` : v;
    for (const axis of AXES) {
      this.countsPerRev[axis] = decodeHex(await this.send('a', axis));
      this.timerFreq[axis] = decodeHex(await this.send('b', axis));
    }
    await this.send('F', 3);
    // If something else left an axis moving, stop it and start from a known state.
    for (const axis of AXES) {
      const st = await this.status(axis);
      if (st.running) await this.send('K', axis);
    }
    for (const axis of AXES) await this.waitStopped(axis);
    this.applied = { 1: { rate: 0, reverse: false }, 2: { rate: 0, reverse: false } };
    this.desired = { 1: 0, 2: 0 };
  }

  async status(axis: AxisId): Promise<AxisStatus> {
    return decodeStatus(await this.send('f', axis));
  }

  /** Encoder angle of each axis, in degrees. */
  async positions(): Promise<Record<AxisId, number>> {
    const out = { 1: 0, 2: 0 } as Record<AxisId, number>;
    for (const axis of AXES) {
      const counts = decodeHex(await this.send('j', axis)) - POSITION_OFFSET;
      out[axis] = this.countsPerRev[axis] ? (counts * 360) / this.countsPerRev[axis] : 0;
    }
    return out;
  }

  get busy(): boolean {
    return this.pumping;
  }

  /** Ask an axis to move at a signed speed (deg/s). Latest call wins. */
  setRate(axis: AxisId, degPerSec: number): void {
    this.desired[axis] = degPerSec;
    void this.pump();
  }

  /** Stop both axes. hard = instant stop (emergency button). */
  async stopAll(hard = false): Promise<void> {
    this.desired = { 1: 0, 2: 0 };
    if (hard) {
      // Emergency: instant stop on both axes regardless of what we think they are doing.
      for (const axis of AXES) {
        await this.send('L', axis).catch((e) => this.onError?.(e as Error));
        this.applied[axis] = { rate: 0, reverse: false };
      }
    }
    await this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (;;) {
        const axis = AXES.find((a) => this.desired[a] !== this.applied[a].rate);
        if (!axis) break;
        try {
          await this.apply(axis, this.desired[axis]);
        } catch (err) {
          this.onError?.(err as Error);
          // Best effort: make sure nothing keeps moving after a failure.
          await this.send('L', axis).catch(() => undefined);
          this.applied[axis] = { rate: 0, reverse: false };
          this.desired[axis] = 0;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async apply(axis: AxisId, target: number): Promise<void> {
    const cur = this.applied[axis];

    if (target === 0) {
      if (cur.rate !== 0) await this.send('K', axis);
      this.applied[axis] = { rate: 0, reverse: false };
      return;
    }

    const reverse = target < 0;
    const period = encodeHex(stepPeriod(target, this.countsPerRev[axis], this.timerFreq[axis]), 6);

    // Same direction while moving: just change speed on the fly.
    if (cur.rate !== 0 && cur.reverse === reverse) {
      await this.send('I', axis, period);
      this.applied[axis] = { rate: target, reverse };
      return;
    }

    // Direction change: the controller only accepts a new mode once the motor has stopped.
    if (cur.rate !== 0) {
      await this.send(Math.abs(cur.rate) < INSTANT_STOP_BELOW_DEG_S ? 'L' : 'K', axis);
      this.applied[axis] = { rate: 0, reverse: false };
      await this.waitStopped(axis);
    }

    await this.send('G', axis, slewModeData(reverse));
    await this.send('I', axis, period);
    // The user may have let go (or hit STOP) while we were setting up.
    if (this.desired[axis] === 0) return;
    await this.send('J', axis);
    this.applied[axis] = { rate: target, reverse };
  }

  private async waitStopped(axis: AxisId, timeoutMs = 4000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (!(await this.status(axis)).running) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new MountError(`El eje ${axis} no se detuvo`);
  }
}
