import { z } from "zod";

const devServer = z.looseObject({
  id: z.string(),
  label: z.string(),
  cwd: z.string(),
  pid: z.number().optional(),
  status: z.enum(["running", "stopped", "failed"]),
  ports: z.array(z.number()),
  startedAt: z.string(),
});
export type DevServer = z.infer<typeof devServer>;
export function readServerReply(action: "list", result: unknown): DevServer[];
export function readServerReply(action: string, result: unknown): unknown;
export function readServerReply(action: string, result: unknown) {
  return action === "list" ? z.array(devServer).parse(result) : result;
}
