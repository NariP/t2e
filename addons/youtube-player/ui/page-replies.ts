import { z } from "zod";

export const playback = z.looseObject({
  ready: z.boolean().default(false),
  ended: z.boolean().optional(),
  videoId: z.string().nullish(),
  repeat: z.enum(["off", "all", "one"]).optional(),
  shuffle: z.boolean().optional(),
  canRepeatAll: z.boolean().optional(),
  canShuffle: z.boolean().optional(),
  canNext: z.boolean().optional(),
  canPrevious: z.boolean().optional(),
  paused: z.boolean().optional(),
  muted: z.boolean().optional(),
  title: z.string().optional(),
  thumbnail: z.string().optional(),
  currentTime: z.number().optional(),
  duration: z.number().optional(),
  volume: z.number().optional(),
  error: z.string().optional(),
});

export const catalog = z.looseObject({
  url: z.string(),
  items: z.array(
    z.looseObject({
      id: z.string(),
      title: z.string(),
      url: z.string(),
      thumbnail: z.string().optional(),
      channel: z.string().optional(),
      duration: z.string().optional(),
    }),
  ),
});
