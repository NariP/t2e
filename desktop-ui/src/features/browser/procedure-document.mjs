const allowed = ["inspect", "scroll", "search", "navigate", "button", "chooseFile", "publish"];
function safeOrigin(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw Error("Select an HTTPS origin.");
  return parsed.origin;
}
export function record(url, steps) {
  const origin = safeOrigin(url);
  if (
    !Array.isArray(steps) ||
    !steps.length ||
    steps.length > 24 ||
    steps.some((s) => !allowed.includes(s))
  )
    throw Error("Choose up to 24 reviewed steps.");
  return { version: 1, origin, steps: [...steps] };
}
export function documentFor(name, procedure) {
  if (!/^t2e-browser-[a-z0-9-]{1,48}$/.test(name))
    throw Error("Use a short lower-case skill name.");
  const verified = record(procedure.origin, procedure.steps);
  return `---\nname: ${name}\ndescription: Guide the user through a reviewed browser procedure for ${verified.origin}.\n---\n\nOpen this origin in the organization's selected browser. Review each available step with the user. The user selects attachments using the browser file picker and confirms each publication separately. A submission receipt records the attempt. Ask the user to check the site's result.\n\n\x60\x60\x60t2e-browser\n${JSON.stringify(verified)}\n\x60\x60\x60\n`;
}
export function readDocument(doc, origin) {
  if (typeof doc !== "string" || doc.length > 12000)
    throw Error("Choose a reviewed browser procedure.");
  const matches = [...doc.matchAll(/^`{3}t2e-browser\n([^\n]+)\n`{3}$/gm)];
  if (matches.length !== 1) throw Error("Choose a reviewed browser procedure.");
  const parsed = JSON.parse(matches[0][1]);
  if (
    parsed.version !== 1 ||
    parsed.origin !== safeOrigin(origin) ||
    Object.keys(parsed).sort().join(",") !== "origin,steps,version"
  )
    throw Error("This procedure belongs to another origin or version.");
  return record(parsed.origin, parsed.steps);
}
