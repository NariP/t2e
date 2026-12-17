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
