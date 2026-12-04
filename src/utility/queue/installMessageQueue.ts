import chalk from "chalk";
import * as Discord from "discord.js";
import { messageQueue } from "./messageQueue";

/**
 * @brief Bridges every message the bot emits into {@link messageQueue}.
 *
 * discord.js copies its `send` / `reply` / `followUp` helpers onto each concrete
 * channel and interaction class with `applyToClass`, so patching the prototype of
 * those classes is enough to cover the roughly 350 call sites in this project
 * without editing a single command file.
 *
 * Not everything belongs in a queue: interaction acknowledgements (`deferReply`,
 * `deferUpdate`, `update`, `showModal`) must reach Discord within three seconds and
 * are deliberately left untouched.
 */

type AnyFunction = (...args: any[]) => any;

/**
 * Classes that receive `TextBasedChannel.applyToClass` and therefore own a real
 * `send`.
 *
 * `User` and `GuildMember` are intentionally left out: their `send` only opens a
 * DM channel and then calls `dmChannel.send()`, which is queued here under the
 * DM channel id, the bucket Discord actually rate limits. Wrapping them too would
 * add a pointless second hop. `ThreadOnlyChannel` (forums) and
 * `PartialGroupDMChannel` have no `send` in discord.js at all.
 */
const CHANNEL_CLASSES = [
  "BaseGuildTextChannel",
  "BaseGuildVoiceChannel",
  "ThreadChannel",
  "DMChannel",
];

/** Classes that receive `InteractionResponses.applyToClass`. */
const INTERACTION_CLASSES = [
  "CommandInteraction",
  "MessageComponentInteraction",
  "ModalSubmitInteraction",
];

const EPHEMERAL_FLAG = 64;

/**
 * How long to wait for a queue slot before acknowledging the interaction, so the
 * three second interaction deadline is never missed while the queue is busy.
 */
const AUTO_DEFER_AFTER_MS = 1_800;

/** Bucket key for a channel-like object (channel, DM, user, member). */
function bucketForChannel(target: any): string {
  if (target && typeof target.id === "string") return `ch:${target.id}`;
  return "ch:unknown";
}

/** Bucket key for an interaction response, kept per channel so order is preserved. */
function bucketForInteraction(interaction: any): string {
  if (typeof interaction?.channelId === "string" && interaction.channelId) {
    return `ch:${interaction.channelId}`;
  }
  return `ch:interaction:${interaction?.id ?? "unknown"}`;
}

function labelForInteraction(interaction: any): string {
  if (typeof interaction?.commandName === "string")
    return `/${interaction.commandName}`;
  if (typeof interaction?.customId === "string") return interaction.customId;
  return interaction?.id ?? "interaction";
}

/** Whether a reply payload asks for an ephemeral (only-you-see-it) response. */
function isEphemeralPayload(options: unknown): boolean {
  if (typeof options !== "object" || options === null) return false;

  const source = options as Record<string, any>;
  if (source.ephemeral === true) return true;

  const flags = source.flags;
  if (typeof flags === "number")
    return (flags & EPHEMERAL_FLAG) === EPHEMERAL_FLAG;
  if (Array.isArray(flags)) {
    return flags.some(
      (flag) => flag === "Ephemeral" || flag === EPHEMERAL_FLAG,
    );
  }
  if (typeof flags === "object" && flags !== null) {
    if (typeof flags.bitfield === "number") {
      return (flags.bitfield & EPHEMERAL_FLAG) === EPHEMERAL_FLAG;
    }
    if (typeof flags.has === "function") {
      try {
        return flags.has(EPHEMERAL_FLAG) === true;
      } catch {
        return false;
      }
    }
  }

  return false;
}

/**
 * @brief Turn a reply payload into an edit payload after an automatic defer.
 *
 * The acknowledgement already carried the ephemeral flag, and `withResponse` /
 * `fetchReply` only make sense for interactions that have not been acknowledged.
 */
function toEditPayload(options: unknown): unknown {
  if (typeof options !== "object" || options === null) return options;

  const prototype = Object.getPrototypeOf(options);
  if (prototype !== Object.prototype && prototype !== null) return options;

  const clone: Record<string, unknown> = {
    ...(options as Record<string, unknown>),
  };
  delete clone.flags;
  delete clone.ephemeral;
  delete clone.withResponse;
  delete clone.fetchReply;

  return clone;
}

/** Replace `proto[name]` with a queue-aware wrapper built by `wrap`. */
function patch(
  proto: any,
  name: string,
  wrap: (original: AnyFunction) => AnyFunction,
): boolean {
  const original = proto?.[name];
  if (typeof original !== "function") return false;
  if ((original as any).__queueWrapped === true) return false;

  const wrapped = wrap(original);
  (wrapped as any).__queueWrapped = true;

  Object.defineProperty(proto, name, {
    value: wrapped,
    writable: true,
    enumerable: false,
    configurable: true,
  });

  return true;
}

/** Wrap a channel-style `send` so the message waits for its turn. */
function wrapChannelSend(original: AnyFunction): AnyFunction {
  return function queuedSend(this: any, ...args: any[]) {
    const key = bucketForChannel(this);
    return messageQueue.enqueue({
      key,
      priority: "normal",
      label: `send:${key}`,
      run: () => original.apply(this, args),
    });
  };
}

/**
 * Wrap `interaction.reply`.
 *
 * If the queue is backed up and the three second window is about to close, the
 * interaction is deferred first and the original payload is delivered through
 * `editReply` instead, so the user still gets an answer rather than
 * "This interaction failed".
 */
function wrapInteractionReply(original: AnyFunction): AnyFunction {
  return function queuedReply(this: any, ...args: any[]) {
    const interaction = this;
    const options = args[0];

    let jobStarted = false;
    let deferTimer: NodeJS.Timeout | null = null;

    if (!interaction.replied && !interaction.deferred) {
      const ephemeral = isEphemeralPayload(options);

      deferTimer = setTimeout(() => {
        if (jobStarted || interaction.replied || interaction.deferred) return;
        Promise.resolve(
          interaction.deferReply(ephemeral ? { flags: EPHEMERAL_FLAG } : {}),
        ).catch(() => undefined);
      }, AUTO_DEFER_AFTER_MS);

      if (typeof deferTimer.unref === "function") deferTimer.unref();
    }

    const queued = messageQueue.enqueue({
      key: bucketForInteraction(interaction),
      priority: "high",
      label: `reply:${labelForInteraction(interaction)}`,
      run: () => {
        jobStarted = true;
        if (deferTimer) {
          clearTimeout(deferTimer);
          deferTimer = null;
        }

        // Deferred while waiting: the content has to go out as an edit.
        if (!interaction.replied && interaction.deferred) {
          return interaction.editReply(toEditPayload(options));
        }

        return original.apply(interaction, args);
      },
    });

    const timer = deferTimer;
    if (!timer) return queued;

    return queued.finally(() => clearTimeout(timer));
  };
}

/** Wrap `interaction.editReply` / `interaction.followUp` so they are paced too. */
function wrapInteractionWrite(
  original: AnyFunction,
  label: string,
): AnyFunction {
  return function queuedWrite(this: any, ...args: any[]) {
    return messageQueue.enqueue({
      key: bucketForInteraction(this),
      priority: "high",
      label: `${label}:${labelForInteraction(this)}`,
      run: () => original.apply(this, args),
    });
  };
}

function resolveClass(name: string): any {
  return (Discord as unknown as Record<string, any>)[name];
}

/**
 * @brief Periodically report a backlog, so a burst of traffic is visible in the
 * console instead of looking like the bot went silent.
 */
function startBacklogReporter(intervalMs: number = 60_000): NodeJS.Timeout {
  const timer = setInterval(() => {
    const stats = messageQueue.stats();
    if (stats.pending === 0) return;

    console.log(
      chalk.yellow(
        `[ QUEUE ] ${stats.pending} message(s) waiting across ${stats.keys} channel(s), ` +
          `oldest waited ${Math.round(stats.oldestWaitMs / 1_000)}s.`,
      ),
    );
  }, intervalMs);

  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

let installed = false;

/**
 * @brief Patch discord.js so every outgoing message flows through the queue.
 *
 * Safe to call more than once; repeated calls return `false` immediately.
 *
 * @returns Whether the patch was applied by this call.
 */
export function installMessageQueue(): boolean {
  if (installed) return false;
  installed = true;

  let patched = 0;

  for (const name of CHANNEL_CLASSES) {
    const channelClass = resolveClass(name);
    if (!channelClass?.prototype) continue;
    if (patch(channelClass.prototype, "send", wrapChannelSend)) patched++;
  }

  for (const name of INTERACTION_CLASSES) {
    const interactionClass = resolveClass(name);
    if (!interactionClass?.prototype) continue;

    const proto = interactionClass.prototype;
    if (patch(proto, "reply", wrapInteractionReply)) patched++;
    if (
      patch(proto, "editReply", (original) =>
        wrapInteractionWrite(original, "editReply"),
      )
    ) {
      patched++;
    }
    if (
      patch(proto, "followUp", (original) =>
        wrapInteractionWrite(original, "followUp"),
      )
    ) {
      patched++;
    }
  }

  if (patched === 0) {
    console.warn(
      chalk.yellow(
        "[ QUEUE ] No discord.js send paths were found; messages are not queued.",
      ),
    );
    return false;
  }

  console.log(
    chalk.green(
      `[ QUEUE ] Active - ${patched} send paths routed through the queue ` +
        "(5 per 5s per channel, 25 per second overall, 4 in flight).",
    ),
  );

  startBacklogReporter();

  return true;
}

export { messageQueue };
