import { z } from "zod";
import {
  jellyfinJson,
  JellyfinUnavailable,
  type JellyfinConfig,
} from "./client";
import { jellyfinItemId, remoteText, validEntries } from "./media";
import { jellyfinAnswer } from "./respond";
import type { JellyfinErrors } from "./types";

const WEEK_MS = 7 * 86_400_000;
const ENTRIES_LIMIT = 1000;
const MAX_MESSAGE = 1000;
const MAX_ACCOUNTS = 50;
const NO_NAME = "Sin nombre";

type Ready = Extract<JellyfinErrors, { state: "ready" }>;
type EntryType = "AuthenticationFailed" | "UserLockedOut" | "InstallationFailed";

const optional = <T extends z.ZodType>(schema: T) =>
  schema.nullish().catch(null);

/** Plain text that keeps its lines, without other control characters. */
const message = optional(
  z.string().transform(
    (value) =>
      value
        .replace(/\r\n?/g, "\n")
        .replace(/[^\P{Cc}\n\t]/gu, "")
        .trim()
        .slice(0, MAX_MESSAGE) || null,
  ),
);

const date = z.string().transform((value, context) => {
  const at = Date.parse(value);
  if (!Number.isNaN(at)) return at;
  context.addIssue({ code: "custom", message: "Fecha no válida" });
  return z.NEVER;
});

const taskSchema = z.object({
  Id: z.string().min(1).max(100),
  Name: remoteText,
  LastExecutionResult: z.object({
    Status: z.literal("Failed"),
    EndTimeUtc: date,
    ErrorMessage: message,
  }),
});

const entrySchema = z.object({
  Id: z.number(),
  Type: z.string(),
  Name: remoteText,
  Overview: message,
  UserId: optional(z.string()),
  Date: date,
});
type Entry = z.infer<typeof entrySchema>;

const userSchema = z.object({
  Id: z.string(),
  Name: remoteText,
  Policy: optional(z.object({ IsDisabled: optional(z.boolean()) })),
});

/**
 * Jellyfin only writes the account or the plugin inside a sentence in the
 * language of the server. These are its Spanish and English sentences; with
 * any other the whole sentence is shown, which still names it.
 */
const SENTENCES: Record<EntryType, RegExp[]> = {
  AuthenticationFailed: [
    /^Intento fallido de inicio de sesión de(?: (.*))?$/,
    /^Intento de inicio de sesión fallido desde(?: (.*))?$/,
    /^Error al intentar iniciar sesión de(?: (.*))?$/,
    /^Failed login attempt from(?: (.*))?$/,
  ],
  UserLockedOut: [
    /^El usuario (.*) ha sido bloqueado$/,
    /^User (.*) has been locked out$/,
  ],
  InstallationFailed: [
    /^(.*) error de instalación$/,
    /^(.*) instalación fallida$/,
    /^Falló la instalación de (.*)$/,
    /^(.*) installation failed$/,
  ],
};

function nameIn(type: EntryType, sentence: string | null | undefined): string {
  if (!sentence) return NO_NAME;
  for (const pattern of SENTENCES[type]) {
    const match = pattern.exec(sentence);
    if (match) return match[1]?.trim() || NO_NAME;
  }
  return sentence;
}

async function failedTasks(config: JellyfinConfig): Promise<Ready["tasks"]> {
  const answer = await jellyfinJson(config, "/ScheduledTasks");
  if (!Array.isArray(answer)) throw new JellyfinUnavailable(200);
  return validEntries(taskSchema, answer)
    .map(({ Id, Name, LastExecutionResult: result }) => ({
      id: Id,
      name: Name ?? NO_NAME,
      at: new Date(result.EndTimeUtc).toISOString(),
      message: result.ErrorMessage ?? null,
    }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Newest first. Severity is not used: failed installations carry none. */
async function readEntries(
  config: JellyfinConfig,
  type: EntryType,
  since: number,
): Promise<{ entries: Entry[]; total: number }> {
  const answer = z
    .object({
      Items: z.array(z.unknown()),
      TotalRecordCount: optional(z.number().int().nonnegative()),
    })
    .safeParse(
      await jellyfinJson(config, "/System/ActivityLog/Entries", {
        query: {
          type,
          minDate: new Date(since).toISOString(),
          limit: ENTRIES_LIMIT,
        },
      }),
    );
  if (!answer.success) throw new JellyfinUnavailable(200);
  const { Items, TotalRecordCount } = answer.data;
  const entries = validEntries(entrySchema, Items)
    // Jellyfin matches the type as a fragment.
    .filter((entry) => entry.Type === type && entry.Date >= since)
    .sort((a, b) => b.Date - a.Date);
  return {
    entries,
    total:
      Items.length >= ENTRIES_LIMIT
        ? Math.max(entries.length, TotalRecordCount ?? 0)
        : entries.length,
  };
}

type User = { name: string | null; disabled: boolean | null };

/** Only completes names and locks: the block does not depend on it. */
async function readUsers(config: JellyfinConfig): Promise<Map<string, User>> {
  const users = new Map<string, User>();
  try {
    for (const user of validEntries(
      userSchema,
      await jellyfinJson(config, "/Users"),
    )) {
      const id = jellyfinItemId(user.Id);
      if (id)
        users.set(id, {
          name: user.Name ?? null,
          disabled: user.Policy?.IsDisabled ?? null,
        });
    }
  } catch (error) {
    if (!(error instanceof JellyfinUnavailable)) throw error;
  }
  return users;
}

async function accessErrors(
  config: JellyfinConfig,
  since: number,
): Promise<Ready["access"]> {
  const [failed, lockouts] = await Promise.all([
    readEntries(config, "AuthenticationFailed", since),
    readEntries(config, "UserLockedOut", since),
  ]);
  const last = Math.max(
    failed.entries[0]?.Date ?? 0,
    lockouts.entries[0]?.Date ?? 0,
  );
  if (!last) return null;
  const users = lockouts.entries.length
    ? await readUsers(config)
    : new Map<string, User>();

  const accounts = new Map<
    string,
    { name: string; count: number; locked: boolean }
  >();
  // Jellyfin ignores the case of the account name.
  const account = (name: string) => {
    const key = name.toLowerCase();
    const found = accounts.get(key) ?? { name, count: 0, locked: false };
    accounts.set(key, found);
    return found;
  };
  for (const entry of failed.entries)
    account(nameIn("AuthenticationFailed", entry.Name)).count += 1;
  for (const entry of lockouts.entries) {
    const user = users.get(jellyfinItemId(entry.UserId) ?? "");
    const locked = account(user?.name ?? nameIn("UserLockedOut", entry.Name));
    // An administrator may have enabled the account again since then.
    if (user?.disabled !== false) locked.locked = true;
  }
  return {
    // The attempt that locks an account is already among the failed ones.
    count: failed.total || lockouts.total,
    lastAt: new Date(last).toISOString(),
    accounts: [...accounts.values()]
      .sort(
        (a, b) => Number(b.locked) - Number(a.locked) || b.count - a.count,
      )
      .slice(0, MAX_ACCOUNTS),
  };
}

/** One row per plugin, with its last failure: Jellyfin retries every day. */
async function pluginErrors(
  config: JellyfinConfig,
  since: number,
): Promise<Ready["plugins"]> {
  const { entries } = await readEntries(config, "InstallationFailed", since);
  const plugins = new Map<string, Ready["plugins"][number]>();
  for (const entry of entries) {
    const name = nameIn("InstallationFailed", entry.Name);
    if (!plugins.has(name))
      plugins.set(name, {
        id: String(entry.Id),
        name,
        at: new Date(entry.Date).toISOString(),
        message: entry.Overview ?? null,
      });
  }
  return [...plugins.values()];
}

/** What failed in the last week. Throws `JellyfinUnavailable`. */
export async function readErrors(
  config: JellyfinConfig,
  now = Date.now(),
): Promise<Ready> {
  const since = now - WEEK_MS;
  const [tasks, access, plugins] = await Promise.all([
    failedTasks(config),
    accessErrors(config, since),
    pluginErrors(config, since),
  ]);
  return { state: "ready", tasks, access, plugins };
}

/** GET /api/jellyfin/errors */
export const handleJellyfinErrors = () =>
  jellyfinAnswer<JellyfinErrors>((config) => readErrors(config));
