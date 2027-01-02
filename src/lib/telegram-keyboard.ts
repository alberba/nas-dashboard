/**
 * Keyboard tokens and the action matrix of a Telegram notice.
 *
 * Every button carries a random 128-bit token (`v1:` plus 22 base64url
 * characters, 25 bytes) that the server resolves on consumption. Only its
 * SHA-256 digest is stored, so a database reader cannot replay a button and the
 * callback never carries an episode id, a duration or a user id (BOT-06).
 */

import { createHash, randomBytes } from "node:crypto";
import type { Transaction } from "./incident-store";
import { telegramActionTokens } from "./schema";
import type { TelegramActionButton } from "./telegram";
import {
  INTENT_VERBS,
  tokenActionOf,
  type IntentActionId,
} from "./telegram-intents";

/** A rendered keyboard is usable for a week; later renders renew it. */
export const TELEGRAM_TOKEN_TTL_MS = 7 * 86_400_000;

/** Closed set of button actions; everything else is deduced server-side. */
export const TELEGRAM_ACTIONS = [
  "ack",
  "snooze_1h",
  "snooze_24h",
  "unsnooze",
  "why",
  "menu_open",
  "menu_close",
  "act_start",
  "act_restart",
  "act_reboot",
  "act_backup_now",
  "act_deploy_now",
  "intent_cancel",
] as const;

export type TelegramAction = (typeof TELEGRAM_ACTIONS)[number];

/** `v1:` versions the token format, not the phase scope. */
const CALLBACK_DATA_PATTERN = /^v1:[A-Za-z0-9_-]{22}$/;

const ACTION_LABELS: Record<TelegramAction, string> = {
  ack: "Visto",
  snooze_1h: "Silenciar 1 h",
  snooze_24h: "Silenciar 24 h",
  unsnooze: "Quitar silencio",
  why: "¿Por qué?",
  menu_open: "Más…",
  menu_close: "Volver",
  intent_cancel: "Cancelar",
  act_start: INTENT_VERBS.start,
  act_restart: INTENT_VERBS.restart,
  act_reboot: INTENT_VERBS.reboot,
  act_backup_now: INTENT_VERBS["backup-now"],
  act_deploy_now: INTENT_VERBS["deploy-now"],
};

/** 128 random bits, base64url: 22 characters, 25 bytes with the prefix. */
export function generateActionToken(): string {
  return `v1:${randomBytes(16).toString("base64url")}`;
}

/** The digest that lives in the database; the plain token never persists. */
export function hashActionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Strict parser: anything that is not a well-formed token is null. */
export function parseCallbackData(data: unknown): string | null {
  return typeof data === "string" && CALLBACK_DATA_PATTERN.test(data) ? data : null;
}

/** The two keyboards of an open notice: the usual one and «Más…». */
export type KeyboardView = "normal" | "actions";

export type KeyboardState = {
  resolved: boolean;
  acknowledged: boolean;
  snoozed: boolean;
  /** Host actions the notice offers (D-01 to D-03); absent means none. */
  offered?: readonly IntentActionId[];
  view?: KeyboardView;
  /** A pending, unexpired intent already holds the notice (D-10). */
  liveIntent?: boolean;
  /** A person's report: nothing to silence, explain or act on. */
  report?: boolean;
};

/**
 * Actions a state offers. The usual keyboard has what gets used: the fix, if the
 * condition has one, and a long silence; the rest waits behind «Más…». A
 * resolved episode offers nothing (D-06), a silenced one offers its removal
 * instead of a new silence and acknowledging is never undone from the chat
 * (D-13, D-02). A live intent takes the place of the fixes and of the menu: its
 * cancel button stays even after the episode resolved (D-05).
 */
export function keyboardActions(state: KeyboardState): TelegramAction[] {
  const cancel: TelegramAction[] = state.liveIntent ? ["intent_cancel"] : [];
  if (state.resolved) return cancel;
  const ack: TelegramAction[] = state.acknowledged ? [] : ["ack"];
  if (state.report) return ack;
  if (state.view === "actions" && !state.liveIntent)
    return [
      ...ack,
      ...(state.snoozed ? [] : (["snooze_1h"] as const)),
      "why",
      "menu_close",
    ];
  return [
    ...(state.liveIntent ? [] : (state.offered ?? []).map(tokenActionOf)),
    state.snoozed ? "unsnooze" : "snooze_24h",
    ...(state.liveIntent ? cancel : (["menu_open"] as const)),
  ];
}

/** Minimal writer both a pool client and a transaction satisfy. */
export type TokenExecutor = Pick<Transaction, "insert">;

/**
 * Persists one hashed token per action and returns the plain `callback_data`
 * values to render. Called at render time, so a failed send only leaves
 * harmless unused rows.
 */
export async function issueActionTokens(
  executor: TokenExecutor,
  input: {
    incidentId: number;
    chatId: string;
    actions: readonly TelegramAction[];
    now?: number;
  },
): Promise<Partial<Record<TelegramAction, string>>> {
  if (input.actions.length === 0) return {};
  const now = input.now ?? Date.now();
  const expiresAt = new Date(now + TELEGRAM_TOKEN_TTL_MS);
  const issued: Partial<Record<TelegramAction, string>> = {};
  const rows = input.actions.map((action) => {
    const token = generateActionToken();
    issued[action] = token;
    return {
      tokenHash: hashActionToken(token),
      incidentId: input.incidentId,
      action,
      chatId: input.chatId,
      expiresAt,
    };
  });
  await executor.insert(telegramActionTokens).values(rows);
  return issued;
}

/**
 * Turns issued tokens into the whole keyboard. The fixes, or the confirmation
 * link of a live intent, go first; the link to the hub shares one row with the
 * silence and the way into «Más…», whose own view needs no link.
 */
export function renderKeyboard(
  issued: Partial<Record<TelegramAction, string>>,
  options: { openUrl: string; confirm?: { text: string; url: string } },
): TelegramActionButton[][] {
  const row = (...actions: TelegramAction[]): TelegramActionButton[] =>
    actions.flatMap((action) => {
      const token = issued[action];
      return token ? [{ text: ACTION_LABELS[action], callbackData: token }] : [];
    });
  const rows = issued.menu_close
    ? [row("ack", "snooze_1h"), row("why", "menu_close")]
    : [
        row(...TELEGRAM_ACTIONS.filter((action) => action.startsWith("act_"))),
        options.confirm ? [options.confirm] : [],
        [
          { text: "Abrir", url: options.openUrl },
          ...row("ack", "snooze_24h", "unsnooze", "intent_cancel", "menu_open"),
        ],
      ];
  return rows.filter((buttons) => buttons.length > 0);
}
