import { nodeObservation } from "./verification.mjs";
export default async function* report(events) {
  for await (const event of events) {
    const row = nodeObservation(event);
    if (row) yield `${JSON.stringify(row)}\n`;
  }
}
