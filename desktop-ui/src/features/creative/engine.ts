export type Make = {
  kind: string;
  models: string[];
  resolutions: string[];
  duration: { min: number; max: number } | null;
  references: number;
};
export type EngineChoices = {
  makes: Make[];
  ratios: string[];
  paid: boolean;
  ownServer: boolean;
};
export type Engine = EngineChoices & {
  connector: string;
  revision: number;
  name: string;
  requiresAuth: boolean;
};
export type Request = {
  thread: string;
  organization: string;
  connector: string;
  revision: number;
  account: string;
  model: string;
  kind: string;
  prompt: string;
  references: { digest: string; name: string }[];
  schedule: number;
  duration: number;
  ratio: string;
  resolution: string;
};

const REFERENCE_FILES: Record<string, RegExp> = {
  image: /\.(png|jpe?g|webp)$/iu,
  video: /\.(png|jpe?g|webp|mp4|mp3|wav)$/iu,
};
export const canReference = (kind: string, name: string) =>
  REFERENCE_FILES[kind]?.test(name) ?? false;

export function startingChoices(make: Make | undefined) {
  const { min = 0, max = 0 } = make?.duration ?? {};
  return {
    model: make?.models[0] ?? "",
    resolution: make?.resolutions[0] ?? "",
    duration: Math.min(Math.max(6, min), max),
  };
}
