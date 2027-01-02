// Movement of the phones in a match in a public place (SPEC §5.5, §7.3, ADR-0044): reads this phone's movement, sends it in small
// batches, takes in the others', and feeds the comparison (MovementEvidence) that IdentityResolver asks.
//
// All times given to the comparison are server time. Without a clock estimate, or without sensors, the parts that need them do
// nothing: names are then confirmed by tap. The owner calls sample() and flush() on timers.

import type { ClockSync } from '../ar/clockSync';
import { MovementEvidence } from '../ar/movement';
import { Batcher, HealthCheck, PhoneMotion, type AbsoluteRotations, type CompassEvents } from '../ar/phoneMotion';
import type { DetectionFrame, MotionSensorApi, Track } from '../types';
import type { PlayerMotion } from '../../../shared/protocol';
import type { MotionBatch } from '../../../shared/motionWire';

/** Readings are taken slightly in the past, between two sensor events: evenly spaced instead of "the last one, however old". */
const READ_DELAY_MS = 25;

export type ServerClock = Pick<ClockSync, 'toServer' | 'errorMs' | 'ready'>;

export class MovementLink {
  readonly evidence = new MovementEvidence();
  /** Batches sent and received (debug, tests). */
  sent = 0;
  received = 0;
  private readonly phone: PhoneMotion;
  private readonly batcher = new Batcher();
  private health = new HealthCheck();

  constructor(
    private readonly motion: MotionSensorApi,
    private readonly clock: ServerClock,
    private readonly send: (batch: MotionBatch) => boolean,
    private readonly now: () => number = () => performance.now(),
    /** The player does not want to share movement (motionConsent.ts). Checked here, where the data leaves the phone. */
    private readonly refused: () => boolean = () => false,
  ) {
    this.phone = new PhoneMotion(motion, now);
  }

  /** Listens for the compass; returns how to stop. */
  listen(target: CompassEvents | AbsoluteRotations): () => void {
    return this.phone.listen(target);
  }

  /** Every MOTION_SAMPLE_MS. `share`: the others may have it (public place, countdown or playing, connected). */
  sample(share: boolean): void {
    if (share && this.refused()) share = false;
    const at = this.now() - READ_DELAY_MS;
    const r = this.motion.state === 'active' ? this.phone.read(at) : null;
    const health = this.health.update(this.motion.state, r, at);
    if (!share) this.batcher.take();
    if (!r || !this.clock.ready) return;
    const t = this.clock.toServer(at);
    this.evidence.addOwn({ t, ...r });
    if (share && health === 'ok') this.batcher.add(t, r);
  }

  /** Every MOTION_BATCH_MS. */
  flush(): void {
    const b = this.batcher.take();
    if (!b || this.refused()) return;
    if (this.send({ ...b, compass: this.phone.source, clockErr: Math.round(this.clock.errorMs), screen: this.motion.screenAngle() })) this.sent++;
  }

  /** `motions` from the server; batches of people who are not (or no longer) in the room are ignored. */
  receive(from: readonly PlayerMotion[], known: (playerId: string) => boolean): void {
    for (const { id, ...batch } of from) {
      if (!known(id)) continue;
      this.received++;
      this.evidence.addBatch(id, batch);
    }
  }

  /** The people of a detection picture, after the tracker took it in. */
  addFrame(frame: DetectionFrame, tracks: readonly Track[]): void {
    if (!this.clock.ready) return;
    // A guessed body does not move like the person.
    const seen = tracks.filter((t) => !t.stale && t.foundBy !== 'box');
    if (seen.length) this.evidence.addFrame(this.clock.toServer(frame.captureTime), frame.videoWidth, frame.videoHeight, seen);
  }

  /** Once per drawn picture: does a small part of the comparisons. */
  step(now: number): void {
    if (this.clock.ready) this.evidence.step(this.clock.toServer(now));
  }

  /** The tracker started anew, or the page was hidden: nothing from before can be compared any more. */
  reset(): void {
    this.evidence.reset();
    this.batcher.take();
    this.health = new HealthCheck();
    this.phone.forgetCompass();
  }
}
