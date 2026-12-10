export type BrowserProcedure = { version: 1; origin: string; steps: string[] };
export function record(url: string, steps: string[]): BrowserProcedure;
export function documentFor(name: string, procedure: BrowserProcedure): string;
export function readDocument(doc: string, origin: string): BrowserProcedure;
