import { z } from "zod";
export const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["start", "stop", "restart"]),
    id: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({
    action: z.literal("update-container"),
    id: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({
    action: z.literal("reboot"),
    confirmation: z.literal("REINICIAR NAS"),
  }),
]);
/** Thresholds only: internal watch metadata is never accepted from the body. */
export const settingsSchema = z
  .object({
    cpu: z.number().min(50).max(100),
    memory: z.number().min(50).max(100),
    disk: z.number().min(50).max(99),
    temperature: z.number().min(40).max(110),
    sustainedSeconds: z.number().int().min(30).max(1800),
  })
  .strict();
export function sampleInterval(hasVisibleTab: boolean) {
  return hasVisibleTab ? 5000 : 30000;
}
