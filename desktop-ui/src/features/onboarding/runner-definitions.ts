import definitions from "../../../../src-tauri/declarations/runners.json" with { type: "json" };
import type { RunnerId } from "../../lib/ipc.generated";
import type { TierCell, TierKey } from "../../lib/model-tiers";

type Definition<Id extends string> = {
  id: Id;
  label: string;
  longName: string;
  onboardingName: string;
  program: string;
  install: { command: string; docsUrl: string };
  login: string[];
  reviewer: Id;
  firstReviewer: Id;
  efforts: string[];
  chat: TierCell;
  tiers: Record<TierKey, TierCell>;
};

export type Provider = RunnerId;
type Definitions<Id extends string> = [Definition<Id>, ...Definition<Id>[]];
export const runnerDefinitions = definitions as Definitions<Provider>;

export function providerList<Id extends string>(rows: Definitions<Id>) {
  const ids = rows.map((row) => row.id) as [Id, ...Id[]];
  function name(id: string | undefined, long = false) {
    const row = rows.find((item) => item.id === id) ?? rows[0];
    return long ? row.longName : row.label;
  }
  function tiers(key: TierKey) {
    return Object.fromEntries(rows.map((row) => [row.id, row.tiers[key]])) as Record<Id, TierCell>;
  }
  const byId = Object.fromEntries(rows.map((row) => [row.id, row])) as Record<Id, Definition<Id>>;
  return { ids, name, tiers, byId };
}

const list = providerList(runnerDefinitions);
export const PROVIDERS = list.ids;
export const providerById = list.byId;
export const defaultReviewer = runnerDefinitions[0].id;
export const crossReviewer = runnerDefinitions[0].reviewer;
export function isDefaultReviewer(value: unknown): value is Provider {
  return value === defaultReviewer || value === crossReviewer;
}
export const providerName = list.name;
export const tierDefaults = list.tiers;
export const isProvider = (v: unknown): v is Provider => PROVIDERS.includes(v as Provider);
