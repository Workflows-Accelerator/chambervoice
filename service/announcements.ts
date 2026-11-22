/**
 * The one voice for news the user did not ask for.
 *
 * `supervision` decides *what* is worth saying when a session changes; this
 * module decides *when*, and it is the only place that calls the provider for
 * an announcement. Without it, every finished session calls `sendText` on its
 * own: two sessions finishing inside a second write two frames, and on the
 * composed provider the second call cancels the first turn (`cancelTurn`), so
 * the user's own answer is truncated mid-sentence by an announcement.
 *
 * Four rules, each one a defect this was built for:
 *
 *   1. **One speaker per call.** Nothing is spoken into a call while a
 *      previous announcement is still being said there, and nothing is spoken
 *      while that call's model is answering the user (`isBusy`). Two calls are
 *      two speakers: a line held for one destination never delays another's.
 *      The sink reports no end-of-speech event, so the next line waits out a
 *      duration estimated from the text.
 *   2. **No contradiction.** A `turn-failed` followed by a `turn-finished` for
 *      the same session is one event seen twice: the finish is dropped within
 *      `ANNOUNCEMENT_SETTLE_MS` of the failure.
 *   3. **No stale news.** An announcement that waited behind a turn and then
 *      became older than `ANNOUNCEMENT_MAX_AGE_MS` is dropped rather than
 *      spoken a turn late.
 *   4. **One sentence for a burst.** Two finishes inside
 *      `ANNOUNCEMENT_COALESCE_MS` become "A and B both finished."
 *
 * Every rule is driven by an injected clock in the tests; the module itself
 * owns no global state beyond the singleton at the bottom.
 */

/** How long a queued announcement stays worth saying. */
export const ANNOUNCEMENT_MAX_AGE_MS = 30_000;

/** Two finishes closer together than this are one sentence. */
export const ANNOUNCEMENT_COALESCE_MS = 1_500;

/** A finished turn this soon after a failure for the same session is the same turn. */
export const ANNOUNCEMENT_SETTLE_MS = 5_000;

/** The same news twice (a replayed or double-delivered event) is said once. */
export const ANNOUNCEMENT_DEDUPE_MS = 2_000;

/** Longest queue; beyond it the oldest finish goes. */
export const ANNOUNCEMENT_QUEUE_MAX = 20;

/** How often to look again while the model is answering. */
export const ANNOUNCEMENT_BUSY_POLL_MS = 250;

/** Assumed speaking rate, for spacing one announcement after another. */
const CHARS_PER_SECOND = 14;

/** Fixed cost of starting an utterance (silence, prosody). */
const UTTERANCE_OVERHEAD_MS = 400;

/** A single announcement is never assumed to take longer than this. */
const UTTERANCE_MAX_MS = 12_000;

export type AnnouncementKind = 'finished' | 'failed' | 'question' | 'permission';

export interface Announcement {
  sessionId: string;
  /**
   * The project the session was in when this line was offered. It is captured
   * here, at the moment the news arrives, and never read back from a roster:
   * a session archived or deleted while the line waits must not become "the
   * session has no project" and be handed to whichever call is left.
   * `null` means the host never named one.
   */
  directory: string | null;
  kind: AnnouncementKind;
  /** Already quoted, and already qualified when two sessions share a title. */
  label: string;
  /** The gist for a finish or the error text for a failure; `null` when there is none. */
  detail: string | null;
  /** A ready-made sentence for an ask; `null` for a finish or a failure. */
  text: string | null;
}

/** What a bound announcer speaks through. */
export interface AnnouncementSink {
  /**
   * Which voice owns this line, as an opaque key. `null` means no single voice
   * owns it — two calls share the project, or none is attached — so the line is
   * held, never spoken into a guess.
   */
  route?: (announcement: Announcement) => string | null;
  /**
   * `false` means the call is gone; the line is dropped, never retried.
   * `'hold'` means nothing was said and the line must stay queued: the owner
   * changed between routing and speaking.
   */
  speak: (text: string, announcement: Announcement) => boolean | 'hold' | void;
  /**
   * True while the model is answering the user. The announcer waits: a
   * proactive line during an answer is what truncates it on composed.
   */
  isBusy?: (announcement: Announcement) => boolean;
}

export interface AnnouncerClock {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

const systemClock: AnnouncerClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    if (typeof handle === 'object' && handle !== null && 'unref' in handle) {
      (handle as { unref?: () => void }).unref?.();
    }
    return handle;
  },
  clearTimer: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

interface Said {
  kind: AnnouncementKind;
  at: number;
}

/** The caller's news plus the instant it arrived, for staleness and coalescing. */
interface Queued extends Announcement {
  queuedAt: number;
}

export class Announcer {
  private readonly clock: AnnouncerClock;
  private sink: AnnouncementSink | null = null;
  private queue: Queued[] = [];
  /**
   * Nothing is spoken into this destination before this instant: the previous
   * utterance to it is still running. Per call, because one call's speech must
   * not hold another call's line.
   */
  private readonly quietUntil = new Map<string, number>();
  private timer: unknown = null;
  private readonly lastFailureAt = new Map<string, number>();
  private readonly lastSaid = new Map<string, Said>();

  constructor(clock: AnnouncerClock = systemClock) {
    this.clock = clock;
  }

  /**
   * The one call C1 makes at boot, after the provider exists:
   * `announcements.bind({ speak: (text) => provider.sendText(text, { role: 'assistant' }), isBusy })`.
   * Until it is bound, `supervision` returns the sentence instead, so a
   * forgotten call is audible (unserialised) rather than silent.
   */
  bind(sink: AnnouncementSink | null): void {
    this.sink = sink;
    if (sink) this.pump();
  }

  isBound(): boolean {
    return this.sink !== null;
  }

  /** Drops everything queued and every memory of what was said. */
  clear(): void {
    this.queue = [];
    this.lastFailureAt.clear();
    this.lastSaid.clear();
    this.quietUntil.clear();
    if (this.timer !== null) {
      this.clock.clearTimer(this.timer);
      this.timer = null;
    }
  }

  /** How many lines are waiting; a test reads this, production never does. */
  pendingCount(): number {
    return this.queue.length;
  }

  /**
   * Takes one piece of news. Suppression happens here, before the queue, so a
   * dropped line never delays a live one.
   */
  offer(announcement: Announcement): void {
    const now = this.clock.now();
    const last = this.lastSaid.get(announcement.sessionId);

    if (announcement.kind === 'finished') {
      const failedAt = this.lastFailureAt.get(announcement.sessionId);
      if (failedAt !== undefined && now - failedAt < ANNOUNCEMENT_SETTLE_MS) return;
    }

    if (announcement.kind === 'failed') {
      this.lastFailureAt.set(announcement.sessionId, now);
    }

    if (
      last !== undefined &&
      last.kind === announcement.kind &&
      now - last.at < ANNOUNCEMENT_DEDUPE_MS
    ) {
      return;
    }

    // Already waiting with the same words: a replayed event, not news.
    if (
      this.queue.some(
        (entry) =>
          entry.sessionId === announcement.sessionId &&
          entry.kind === announcement.kind &&
          entry.label === announcement.label &&
          entry.detail === announcement.detail &&
          entry.text === announcement.text,
      )
    ) {
      return;
    }

    this.queue.push({ ...announcement, queuedAt: now });
    while (this.queue.length > ANNOUNCEMENT_QUEUE_MAX) {
      const index = this.queue.findIndex((entry) => entry.kind === 'finished');
      this.queue.splice(index === -1 ? 0 : index, 1);
    }

    this.pump();
  }

  private pump(): void {
    const sink = this.sink;
    if (!sink) return;

    // Staleness is per line, not per head: a line that waited out its welcome
    // is dropped wherever it sits. A held foreign line must not keep a second
    // stale copy of its own news in front of another destination's line.
    // The speaking windows of destinations that are done are forgotten too, so
    // the map holds only the calls that are speaking now.
    const start = this.clock.now();
    this.queue = this.queue.filter(
      (entry) => start - entry.queuedAt <= ANNOUNCEMENT_MAX_AGE_MS,
    );
    for (const [destination, until] of this.quietUntil) {
      if (until <= start) this.quietUntil.delete(destination);
    }

    // Every line that may be spoken now, in one pass. A quiet window belongs to
    // one destination: it must not delay another call's line by the length of
    // this one's utterance, and an idle announcer must not keep a timer awake.
    for (;;) {
      if (this.queue.length === 0) return;

      const now = this.clock.now();
      let wakeIn = Number.POSITIVE_INFINITY;
      let picked = -1;
      for (let index = 0; index < this.queue.length; index += 1) {
        const entry = this.queue[index];
        if (!entry) continue;

        // A line nobody owns is not spoken into a guess. It stays queued and is
        // looked at again; it never stops another destination's line.
        const destination = this.destinationOf(entry);
        if (destination === null) {
          wakeIn = Math.min(wakeIn, ANNOUNCEMENT_BUSY_POLL_MS);
          continue;
        }

        const quietUntil = this.quietUntil.get(destination) ?? 0;
        if (now < quietUntil) {
          // Sleep exactly to the end of that call's utterance, not in 250 ms
          // steps: the window is known.
          wakeIn = Math.min(wakeIn, quietUntil - now);
          continue;
        }

        let busy = false;
        try {
          busy = sink.isBusy?.(entry) === true;
        } catch {
          busy = false;
        }
        if (busy) {
          wakeIn = Math.min(wakeIn, ANNOUNCEMENT_BUSY_POLL_MS);
          continue;
        }

        // A lone finish is held for the coalescing window: two sessions that
        // finish together must be one sentence, and only a queue can know a
        // second one is coming. Anything else (a failure, an ask) speaks at once.
        if (entry.kind === 'finished') {
          const holdUntil = entry.queuedAt + ANNOUNCEMENT_COALESCE_MS;
          if (now < holdUntil) {
            wakeIn = Math.min(wakeIn, holdUntil - now);
            continue;
          }
        }

        picked = index;
        break;
      }

      if (picked === -1) {
        this.schedule(Number.isFinite(wakeIn) ? wakeIn : ANNOUNCEMENT_BUSY_POLL_MS);
        return;
      }

      const first = this.queue[picked];
      if (!first) return;
      const destination = this.destinationOf(first);
      if (destination === null) {
        // Nobody owns it after all; leave the queue as it is and look again.
        this.schedule(ANNOUNCEMENT_BUSY_POLL_MS);
        return;
      }

      // One sentence for a burst, but only for lines the same voice owns:
      // another call must never hear "A and B both finished". Lines for other
      // destinations keep their place and their order.
      const removed: { index: number; entry: Queued }[] = [{ index: picked, entry: first }];
      if (first.kind === 'finished') {
        for (let index = picked + 1; index < this.queue.length; index += 1) {
          const candidate = this.queue[index];
          if (!candidate || candidate.kind !== 'finished') continue;
          if (candidate.queuedAt - first.queuedAt > ANNOUNCEMENT_COALESCE_MS) continue;
          if (this.destinationOf(candidate) !== destination) continue;
          removed.push({ index, entry: candidate });
        }
      }
      for (const item of [...removed].reverse()) this.queue.splice(item.index, 1);

      const group = removed.map((item) => item.entry);
      const text = group.length > 1 ? renderMany(group) : render(first);

      let spoke: boolean | 'hold' = true;
      try {
        spoke = sink.speak(text, first) ?? true;
      } catch {
        spoke = false;
      }
      if (spoke === 'hold') {
        // The owner went away between routing and speaking. Nothing was said, so
        // nothing is lost: every line goes back where it was, in its own order.
        for (const item of removed) this.queue.splice(item.index, 0, item.entry);
        this.schedule(ANNOUNCEMENT_BUSY_POLL_MS);
        return;
      }
      // Spoken or refused, these lines are gone. A refusal drops them (the
      // call is over), and another destination may still be free right now, so
      // the pass goes on instead of sleeping on this one's outcome.
      if (spoke === false) continue;

      this.lastSaid.set(first.sessionId, { kind: first.kind, at: now });
      this.quietUntil.set(destination, now + estimateMs(text));
    }
  }

  /** Looks again now — a call appeared, closed, or changed project. */
  retry(): void {
    this.pump();
  }

  /** The destination key a sink reports, or `null` when it names none. */
  private destinationOf(announcement: Announcement): string | null {
    if (!this.sink?.route) return '';
    try {
      return this.sink.route(announcement);
    } catch {
      return null;
    }
  }

  private schedule(ms: number): void {
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    const delay = Math.max(0, Math.round(ms));
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      this.pump();
    }, delay);
  }
}

/** The one-sentence form of an announcement, used here and by the unbound fallback. */
export function renderOne(announcement: Pick<Announcement, 'label' | 'kind' | 'detail' | 'text'>): string {
  return render(announcement as Announcement);
}

function render(announcement: Announcement): string {
  if (announcement.kind === 'question' || announcement.kind === 'permission') {
    return announcement.text ?? `${announcement.label} needs you.`;
  }
  if (announcement.kind === 'failed') {
    return announcement.detail
      ? `${announcement.label} failed: ${announcement.detail}`
      : `${announcement.label} failed.`;
  }
  return announcement.detail
    ? `${announcement.label} finished: ${announcement.detail}`
    : `${announcement.label} finished.`;
}

function renderMany(group: Announcement[]): string {
  const labels = group.map((entry) => entry.label);
  if (labels.length === 2) return `${labels[0]} and ${labels[1]} both finished.`;
  if (labels.length === 3) return `${labels[0]}, ${labels[1]} and ${labels[2]} all finished.`;
  const rest = labels.length - 3;
  return `${labels[0]}, ${labels[1]}, ${labels[2]} and ${rest} ${rest === 1 ? 'other' : 'others'} finished.`;
}

/** A spoken line's length in milliseconds, bounded. */
export function estimateMs(text: string): number {
  const chars = text.trim().length;
  const speaking = Math.ceil((chars / CHARS_PER_SECOND) * 1_000);
  return Math.min(UTTERANCE_MAX_MS, UTTERANCE_OVERHEAD_MS + speaking);
}

/** The process's one announcer. */
export const announcements = new Announcer();
