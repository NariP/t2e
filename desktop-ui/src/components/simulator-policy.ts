import { z } from "zod";

export const sessionReply = z.looseObject({
  id: z.string(),
  platform: z.string(),
  epoch: z.number(),
  owner: z.enum(["human", "agent"]).nullable(),
  state: z.string(),
  geometry: z.object({ width: z.number(), height: z.number(), revision: z.number() }).nullable(),
  capabilities: z.record(z.string(), z.boolean()),
});
const deviceReply = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  platform: z.string(),
  state: z.string().optional(),
  unavailable: z.boolean().optional(),
  message: z.string().optional(),
});
export const sessionsReply = z.array(sessionReply);
export const devicesReply = z.array(deviceReply);
export const appsReply = z.array(z.object({ id: z.string(), name: z.string().optional() }));
export const appearanceReply = z
  .object({
    source: z.string(),
    image: z.string(),
    width: z.number(),
    height: z.number(),
    screen: z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
      radius: z.number(),
    }),
  })
  .nullable();
export const deliveryReply = z.object({
  delivery: z.string(),
  error: z.object({ message: z.string() }).nullish(),
});
export type Device = z.infer<typeof deviceReply>;
export type Session = z.infer<typeof sessionReply>;
