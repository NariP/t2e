export type ProviderProfile = {
  id: string;
  org: string;
  label: string;
  service: string;
  accountId: string;
  model: string;
  budget?: { dailyUsd: number; requestUsd: number } | null;
};
