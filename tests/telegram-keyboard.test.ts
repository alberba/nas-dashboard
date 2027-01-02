import { describe, expect, it } from "vitest";
import {
  TELEGRAM_ACTIONS,
  generateActionToken,
  issueActionTokens,
  keyboardActions,
  parseCallbackData,
  renderKeyboard,
  type KeyboardState,
  type TelegramAction,
} from "@/lib/telegram-keyboard";
import { hostActionsFor, intentActionIds } from "@/lib/telegram-intents";

/**
 * Pure matrix of the notice keyboard: which action each state offers and where
 * the buttons land. No database; a button is identified by the action its token
 * stands for, never by its label.
 */

const base: KeyboardState = {
  resolved: false,
  acknowledged: false,
  snoozed: false,
};
const OFFERED = hostActionsFor("container:plex");
const CONFIRM = { text: "enlace", url: "https://hub.example.com/#intent=x" };

/** Renders with a token per offered action and names every button by action. */
function layout(state: KeyboardState, withConfirm = false) {
  const issued: Partial<Record<TelegramAction, string>> = {};
  for (const action of keyboardActions(state)) issued[action] = `token-${action}`;
  return renderKeyboard(issued, {
    openUrl: "hub",
    ...(withConfirm ? { confirm: CONFIRM } : {}),
  }).map((row) =>
    row.map((button) =>
      "url" in button
        ? button.url === CONFIRM.url
          ? "confirm"
          : button.url
        : button.callbackData.replace(/^token-/, ""),
    ),
  );
}

describe("keyboard matrix", () => {
  it("keeps one row on a notice without a fix", () => {
    expect(layout(base)).toEqual([["hub", "snooze_24h", "menu_open"]]);
    expect(layout({ ...base, offered: [] })).toEqual([
      ["hub", "snooze_24h", "menu_open"],
    ]);
  });

  it("puts the fix first when the condition has one", () => {
    expect(layout({ ...base, offered: OFFERED })).toEqual([
      ["act_start", "act_restart"],
      ["hub", "snooze_24h", "menu_open"],
    ]);
  });

  it("keeps the less used controls behind the menu", () => {
    expect(layout({ ...base, offered: OFFERED, view: "actions" })).toEqual([
      ["ack", "snooze_1h"],
      ["why", "menu_close"],
    ]);
    expect(
      layout({ ...base, acknowledged: true, snoozed: true, view: "actions" }),
    ).toEqual([["why", "menu_close"]]);
  });

  it("offers to remove a live silence instead of a new one", () => {
    expect(layout({ ...base, snoozed: true })).toEqual([
      ["hub", "unsnooze", "menu_open"],
    ]);
  });

  it.each(["normal", "actions"] as const)(
    "shows the confirmation and its cancel while an intent is live (%s)",
    (view) => {
      expect(
        layout({ ...base, offered: OFFERED, view, liveIntent: true }, true),
      ).toEqual([["confirm"], ["hub", "snooze_24h", "intent_cancel"]]);
    },
  );

  it("leaves only the link once resolved, and the live intent if there is one", () => {
    for (const view of ["normal", "actions"] as const) {
      const resolved = { ...base, resolved: true, offered: OFFERED, view };
      expect(layout(resolved)).toEqual([["hub"]]);
      expect(layout({ ...resolved, liveIntent: true }, true)).toEqual([
        ["confirm"],
        ["hub", "intent_cancel"],
      ]);
    }
  });

  it("only lets a person's report be opened and acknowledged", () => {
    expect(layout({ ...base, report: true })).toEqual([["hub", "ack"]]);
    expect(layout({ ...base, report: true, acknowledged: true })).toEqual([
      ["hub"],
    ]);
  });
});

describe("callback data of the menu buttons", () => {
  it("is v1 plus 22 characters and 25 bytes for every action", async () => {
    const rows: Array<{ tokenHash: string }> = [];
    const executor = {
      insert: () => ({
        values: async (values: Array<{ tokenHash: string }>) => {
          rows.push(...values);
        },
      }),
    };
    const issued = await issueActionTokens(
      executor as unknown as Parameters<typeof issueActionTokens>[0],
      { incidentId: 1, chatId: "1", actions: TELEGRAM_ACTIONS },
    );
    expect(Object.keys(issued).sort()).toEqual([...TELEGRAM_ACTIONS].sort());
    for (const action of ["menu_open", "menu_close", "intent_cancel", ...TELEGRAM_ACTIONS.filter((a) => a.startsWith("act_"))]) {
      const token = issued[action as TelegramAction]!;
      expect(token).toMatch(/^v1:[A-Za-z0-9_-]{22}$/);
      expect(Buffer.byteLength(token)).toBe(25);
      expect(parseCallbackData(token)).toBe(token);
    }
    expect(Buffer.byteLength(generateActionToken())).toBeLessThanOrEqual(64);
  });
});

describe("host actions of the menu", () => {
  it("never include updating an image, stopping or removing", () => {
    const everything = ["container:plex", "backup-failed", "deploy-failed", "reboot-pending", "connection"]
      .flatMap(hostActionsFor)
      .map(String);
    for (const forbidden of ["update", "update-container", "stop", "remove"]) {
      expect(everything).not.toContain(forbidden);
      expect(intentActionIds).not.toContain(forbidden);
    }
    expect([...TELEGRAM_ACTIONS].filter((a) => /update|stop|remove/.test(a))).toEqual([]);
  });
});
