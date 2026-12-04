import { AsyncLocalStorage } from "node:async_hooks";
import { TokenBucket } from "./tokenBucket";

/**
 * Key of the job that the current async call chain is already executing.
 *
 * A send can legitimately nest inside another send for the same channel: an
 * auto-deferred `interaction.reply` delivers its payload through `editReply`,
 * and `user.send` goes through `dm.send`. Without this guard such a nested call
 * would queue behind the very job that is waiting for it and deadlock.
 */
const activeKey = new AsyncLocalStorage<string>();

/** True when the caller is already running a job belonging to `key`. */
export function isInsideBucket(key: string): boolean {
  return activeKey.getStore() === key;
}

/** True when the caller is already running a job of some channel. */
function isInsideBucketOwner(): boolean {
  return activeKey.getStore() !== undefined;
}

/** Run `work` as the owner of `key`, for the whole async lifetime of the call. */
function runAsBucketOwner<T>(key: string, work: () => Promise<T>): Promise<T> {
  return activeKey.run(key, work);
}

/** Where a job sits relative to others waiting for the same Discord channel. */
export type QueuePriority = "high" | "normal" | "low";

const PRIORITY_WEIGHT: Record<QueuePriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

export interface QueueJobOptions<T> {
  /** Bucket the job belongs to. Usually the channel id, so order per channel is kept. */
  key: string;
  /** The actual API call. Only ever invoked by the queue. */
  run: () => Promise<T>;
  priority?: QueuePriority;
  /** Human readable name used in logs and error reports. */
  label?: string;
}

export interface MessageQueueOptions {
  /** How many messages may be in flight at once (the batch width). */
  concurrency?: number;
  /** Messages allowed per channel within `perKeyWindowMs`. Discord allows 5 / 5s. */
  perKeyLimit?: number;
  perKeyWindowMs?: number;
  /** Process wide ceiling, counted in messages per `globalWindowMs`. */
  globalLimit?: number;
  globalWindowMs?: number;
  /** Total attempts per job before the failure is surfaced to the caller. */
  maxAttempts?: number;
  /** A job waiting longer than this is treated as high priority (anti-starvation). */
  starvationMs?: number;
  /** Hard cap on queued jobs, so a runaway loop cannot exhaust memory. */
  maxPending?: number;
  onError?: (error: unknown, job: QueueFailureInfo) => void;
}

export interface QueueFailureInfo {
  label: string;
  key: string;
  attempts: number;
}

export interface QueueStats {
  /** Jobs waiting to be sent. */
  pending: number;
  /** Jobs currently talking to Discord. */
  active: number;
  /** Distinct channels with work outstanding. */
  keys: number;
  processed: number;
  failed: number;
  retried: number;
  /** Age of the oldest waiting job, in milliseconds. */
  oldestWaitMs: number;
}

interface QueuedJob {
  id: number;
  key: string;
  priority: QueuePriority;
  label: string;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  attempts: number;
  notBefore: number;
  enqueuedAt: number;
  /** Enqueued by a send that is itself running, so it must never wait for a slot. */
  nested: boolean;
}

const DEFAULTS: Required<Omit<MessageQueueOptions, "onError">> = {
  concurrency: 4,
  perKeyLimit: 5,
  perKeyWindowMs: 5_000,
  globalLimit: 25,
  globalWindowMs: 1_000,
  maxAttempts: 3,
  starvationMs: 30_000,
  maxPending: 5_000,
};

/** Discord answers 429 when a bucket is exhausted; those errors carry a retry hint. */
function isRateLimitError(error: unknown): boolean {
  return readNumber(error, "status") === 429 || readNumber(error, "code") === 0;
}

function readNumber(source: unknown, property: string): number | undefined {
  if (typeof source !== "object" || source === null) return undefined;
  const value = (source as Record<string, unknown>)[property];
  return typeof value === "number" ? value : undefined;
}

function readString(source: unknown, property: string): string | undefined {
  if (typeof source !== "object" || source === null) return undefined;
  const value = (source as Record<string, unknown>)[property];
  return typeof value === "string" ? value : undefined;
}

/** Errors that are worth retrying: transient network or Discord-side failures. */
function isTransient(error: unknown): boolean {
  const status = readNumber(error, "status");
  if (status !== undefined) return status >= 500;

  const name = readString(error, "name") ?? "";
  if (name === "FetchError" || name === "AbortError") return true;

  const code = readString(error, "code") ?? "";
  return [
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ENOTFOUND",
    "UND_ERR_SOCKET",
  ].includes(code);
}

/**
 * @brief Ordered, rate limited queue for everything the bot sends.
 *
 * Why this exists: Discord applies a per-channel bucket of roughly 5 messages per
 * 5 seconds. When a few hundred people run a command at the same moment the bot
 * would otherwise fire hundreds of requests at once, trip every bucket, and start
 * collecting 429s (and, in the worst case, a spam flag).
 *
 * The queue keeps one FIFO list per channel, so message order inside a channel is
 * never scrambled, while different channels are drained in parallel up to
 * `concurrency`. A token bucket per channel plus a global bucket decides when the
 * next send may leave, and 429s are honoured by cooling the channel down for the
 * interval Discord asks for.
 */
export class MessageQueue {
  private readonly queues = new Map<string, QueuedJob[]>();
  private readonly busyKeys = new Set<string>();
  private readonly keyBuckets = new Map<string, TokenBucket>();
  private readonly globalBucket: TokenBucket;
  private readonly options: Required<Omit<MessageQueueOptions, "onError">>;
  private readonly onError?: MessageQueueOptions["onError"];

  private active = 0;
  private pending = 0;
  private nextId = 1;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private idleResolvers: Array<() => void> = [];

  private processed = 0;
  private failed = 0;
  private retried = 0;

  constructor(options: MessageQueueOptions = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.onError = options.onError;
    this.globalBucket = new TokenBucket(
      this.options.globalLimit,
      this.options.globalWindowMs,
      this.options.globalLimit,
    );
  }

  /**
   * @brief Add a job to the queue and resolve with its result once it is sent.
   *
   * Rejects immediately when the queue is stopped or full, so a broken loop cannot
   * silently grow without bound.
   */
  enqueue<T>(job: QueueJobOptions<T>): Promise<T> {
    if (this.stopped) {
      return Promise.reject(new Error("Message queue is stopped."));
    }
    // Already inside a job for this channel: run inline instead of waiting behind
    // ourselves. This is what keeps nested sends (reply -> editReply) deadlock free.
    if (isInsideBucket(job.key)) return job.run();

    if (this.pending >= this.options.maxPending) {
      return Promise.reject(
        new Error(
          `Message queue is full (${this.options.maxPending} pending); dropped ${job.label ?? job.key}.`,
        ),
      );
    }

    return new Promise<T>((resolve, reject) => {
      const queued: QueuedJob = {
        id: this.nextId++,
        key: job.key,
        priority: job.priority ?? "normal",
        label: job.label ?? job.key,
        run: job.run as () => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
        attempts: 0,
        notBefore: 0,
        enqueuedAt: Date.now(),
        nested: isInsideBucketOwner(),
      };

      this.insert(queued);
      this.pending++;
      this.pump();
    });
  }

  /** @brief Resolves once every queued job has been sent (or has failed). */
  onIdle(): Promise<void> {
    if (this.pending === 0 && this.active === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.idleResolvers.push(resolve));
  }

  /** @brief Snapshot of the queue for diagnostics. */
  stats(): QueueStats {
    const now = Date.now();
    let oldest = 0;
    for (const queue of this.queues.values()) {
      for (const job of queue) {
        const wait = now - job.enqueuedAt;
        if (wait > oldest) oldest = wait;
      }
    }

    let keys = 0;
    for (const queue of this.queues.values()) {
      if (queue.length > 0) keys++;
    }

    return {
      pending: this.pending,
      active: this.active,
      keys,
      processed: this.processed,
      failed: this.failed,
      retried: this.retried,
      oldestWaitMs: oldest,
    };
  }

  /**
   * @brief Stop sending and reject everything still waiting.
   *
   * In-flight jobs are left alone; they will finish and resolve normally.
   */
  stop(reason = "Message queue stopped."): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    for (const queue of this.queues.values()) {
      for (const job of queue) job.reject(new Error(reason));
    }

    this.queues.clear();
    this.pending = 0;
    this.settleIdle();
  }

  private bucketFor(key: string): TokenBucket {
    let bucket = this.keyBuckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(
        this.options.perKeyLimit,
        this.options.perKeyWindowMs,
        this.options.perKeyLimit,
      );
      this.keyBuckets.set(key, bucket);
    }
    return bucket;
  }

  /** Insert into the channel list, ordered by priority and then arrival time. */
  private insert(job: QueuedJob): void {
    let queue = this.queues.get(job.key);
    if (!queue) {
      queue = [];
      this.queues.set(job.key, queue);
    }

    // A nested send is the continuation of work already in flight on the caller's
    // side, so it goes straight to the front of its channel.
    if (job.nested) {
      queue.unshift(job);
      return;
    }

    const weight = PRIORITY_WEIGHT[job.priority];
    let index = queue.length;
    for (let i = 0; i < queue.length; i++) {
      if (PRIORITY_WEIGHT[queue[i].priority] > weight) {
        index = i;
        break;
      }
    }

    queue.splice(index, 0, job);
  }

  private removeJob(job: QueuedJob): boolean {
    const queue = this.queues.get(job.key);
    if (!queue) return false;

    const index = queue.indexOf(job);
    if (index === -1) return false;

    queue.splice(index, 1);
    if (queue.length === 0) this.queues.delete(job.key);

    this.pending--;
    return true;
  }

  /** Start as many jobs as the limits currently allow. */
  private pump(): void {
    if (this.stopped) return;

    const now = Date.now();

    // Nested sends are already part of an in-flight message, so a full set of
    // slots must not block them: waiting here would deadlock the job that issued
    // them. Only their own channel bucket still applies.
    for (;;) {
      const nestedOnly = this.active >= this.options.concurrency;
      const job = this.nextRunnable(now, nestedOnly);
      if (!job) break;
      this.execute(job);
    }

    this.armTimer();
  }

  private nextRunnable(now: number, nestedOnly: boolean): QueuedJob | null {
    if (!this.globalBucket.canTake(now)) return null;

    let best: QueuedJob | null = null;
    let bestScore = Number.POSITIVE_INFINITY;

    for (const [key, queue] of this.queues) {
      if (queue.length === 0) continue;
      if (this.busyKeys.has(key)) continue;

      const job = queue[0];
      if (nestedOnly && !job.nested) continue;
      if (job.notBefore > now) continue;
      if (!this.bucketFor(key).canTake(now)) continue;

      const starving = now - job.enqueuedAt >= this.options.starvationMs;
      const weight = starving ? 0 : PRIORITY_WEIGHT[job.priority];
      const score = weight * 1e13 + job.enqueuedAt;

      if (score < bestScore) {
        bestScore = score;
        best = job;
      }
    }

    if (!best) return null;

    this.globalBucket.take(now);
    this.bucketFor(best.key).take(now);
    return best;
  }

  /** Schedule a single wake-up for the earliest moment a job could run. */
  private armTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.stopped) return;
    if (this.pending === 0) return;

    const now = Date.now();
    const nestedOnly = this.active >= this.options.concurrency;
    const globalWait = this.globalBucket.waitMs(now);
    let soonest = Number.POSITIVE_INFINITY;

    for (const [key, queue] of this.queues) {
      if (queue.length === 0) continue;
      if (this.busyKeys.has(key)) continue;

      const job = queue[0];
      if (nestedOnly && !job.nested) continue;

      const wait = Math.max(
        job.notBefore - now,
        this.bucketFor(key).waitMs(now),
        globalWait,
      );

      if (wait < soonest) soonest = wait;
    }

    if (!Number.isFinite(soonest)) return;

    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.pump();
      },
      Math.max(5, soonest),
    );
  }

  private execute(job: QueuedJob): void {
    this.active++;
    this.busyKeys.add(job.key);

    void (async () => {
      try {
        const value = await runAsBucketOwner(job.key, () => job.run());
        this.release(job);
        this.processed++;
        job.resolve(value);
      } catch (error) {
        this.active--;
        this.busyKeys.delete(job.key);

        if (this.scheduleRetry(job, error)) return;

        this.removeJob(job);
        this.failed++;
        job.reject(error);
      } finally {
        this.pump();
        this.settleIdle();
      }
    })();
  }

  private release(job: QueuedJob): void {
    this.active--;
    this.busyKeys.delete(job.key);
    this.removeJob(job);
  }

  /**
   * @brief Decide whether a failed job gets another chance.
   *
   * 429s are requeued for exactly as long as Discord asked, and the channel
   * bucket is cooled down so the retry does not immediately trip the same limit.
   */
  private scheduleRetry(job: QueuedJob, error: unknown): boolean {
    const delay = this.retryDelayFor(error, job.attempts);
    if (delay === null) return false;
    if (job.attempts + 1 >= this.options.maxAttempts) return false;

    job.attempts++;
    job.notBefore = Date.now() + delay;
    this.retried++;

    if (isRateLimitError(error)) {
      this.bucketFor(job.key).coolDown(delay);
    }

    this.onError?.(error, {
      label: job.label,
      key: job.key,
      attempts: job.attempts,
    });

    return true;
  }

  private retryDelayFor(error: unknown, attempts: number): number | null {
    const jitter = () => Math.floor(Math.random() * 250);

    if (isRateLimitError(error)) {
      const retryAfter = readNumber(error, "retryAfter") ?? 1_000;
      return Math.max(250, retryAfter) + jitter();
    }

    if (isTransient(error)) {
      return Math.min(10_000, 500 * 2 ** attempts) + jitter();
    }

    // Permission problems, unknown channels and bad payloads will not fix
    // themselves by retrying.
    return null;
  }

  /**
   * Forget pacing state for channels that have gone quiet, so a long lived bot that
   * has touched thousands of channels does not keep a bucket for each of them.
   */
  private pruneBuckets(): void {
    if (this.keyBuckets.size < 1_000) return;

    for (const [key, bucket] of this.keyBuckets) {
      if (this.queues.has(key)) continue;
      if (!bucket.isFull) continue;
      this.keyBuckets.delete(key);
    }
  }

  private settleIdle(): void {
    if (this.pending > 0 || this.active > 0) return;

    this.pruneBuckets();
    if (this.idleResolvers.length === 0) return;

    const resolvers = this.idleResolvers;
    this.idleResolvers = [];
    for (const resolve of resolvers) resolve();
  }
}

/** The single queue shared by the whole process. */
export const messageQueue = new MessageQueue();
