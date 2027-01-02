import { z } from "zod";
export const workflowOptions = (value: unknown) =>
  z
    .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .nullable()
    .parse(value);
