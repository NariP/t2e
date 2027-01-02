import { isCliLogin } from "./git-policy.ts";
import { type Directory, emptyDirectory, personalId } from "./policy.ts";

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue => v !== null && typeof v === "object";
const nonempty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

function valid(data: unknown): data is Directory {
  if (
    !record(data) ||
    !Array.isArray(data.organizations) ||
    !Array.isArray(data.accounts) ||
    !Array.isArray(data.defaults)
  )
    return false;
  const orgs = data.organizations;
  if (
    !orgs.every(
      (o) =>
        record(o) &&
        nonempty(o.id) &&
        nonempty(o.name) &&
        nonempty(o.color) &&
        /^#[0-9a-f]{6}$/i.test(o.color),
    )
  )
    return false;
  const ids = new Set(orgs.map((o) => o.id));
  if (
    ids.size !== orgs.length ||
    !ids.has(personalId) ||
    (data.current !== null && !ids.has(data.current))
  )
    return false;
  const accounts = data.accounts;
  if (
    !accounts.every(
      (a) =>
        record(a) &&
        nonempty(a.id) &&
        (a.archived === undefined || typeof a.archived === "boolean") &&
        (a.secretRef === undefined || nonempty(a.secretRef)) &&
        (a.needsReconnect === undefined || typeof a.needsReconnect === "boolean") &&
        (a.kind === undefined ||
          ["api-key", "password", "oauth", "session"].some((kind) => kind === a.kind)) &&
        nonempty(a.service) &&
        nonempty(a.label) &&
        ids.has(a.owner) &&
        Array.isArray(a.scope) &&
        a.scope.every((o) => ids.has(o)),
    )
  )
    return false;
  if (new Set(accounts.map((a) => a.id)).size !== accounts.length) return false;
  if (
    data.connectorBindings !== undefined &&
    (!Array.isArray(data.connectorBindings) ||
      !data.connectorBindings.every(
        (b) =>
          record(b) &&
          ids.has(b.org) &&
          nonempty(b.connectorId) &&
          nonempty(b.origin) &&
          nonempty(b.service) &&
          (b.keyId === undefined || nonempty(b.keyId)),
      ))
  )
    return false;
  if (data.git !== undefined) {
    if (!record(data.git) || !Array.isArray(data.git.profiles) || !Array.isArray(data.git.bindings))
      return false;
    const profiles = data.git.profiles;
    if (
      !profiles.every(
        (p) =>
          record(p) &&
          nonempty(p.id) &&
          ids.has(p.org) &&
          nonempty(p.name) &&
          nonempty(p.email) &&
          (p.account === undefined || nonempty(p.account)) &&
          (p.cliLogin === undefined || (p.account === undefined && isCliLogin(p.cliLogin))),
      )
    )
      return false;
    if (new Set(profiles.map((p) => p.id)).size !== profiles.length) return false;
    if (
      !data.git.bindings.every(
        (b) =>
          record(b) &&
          (b.repository === null || nonempty(b.repository)) &&
          profiles.some((p) => p.org === b.org && p.id === b.profile),
      )
    )
      return false;
  }
  return data.defaults.every(
    (d) =>
      record(d) &&
      ids.has(d.org) &&
      accounts.some(
        (a) => a.id === d.account && a.service === d.service && a.scope.includes(d.org),
      ),
  );
}

export type Lock = <T>(work: () => Promise<T>) => Promise<T>;
export function makeSectionRepository<T>(
  storage: { read(): Promise<unknown>; write(value: T): Promise<void> },
  parse: (value: unknown) => T,
  lock?: Lock,
) {
  let tail: Promise<unknown> = Promise.resolve();
  const read = async () => parse(await storage.read());
  function update(change: (value: T) => T) {
    const apply = async () => {
      const before = await read();
      const result = change(before);
      if (result !== before) await storage.write(parse(result));
      return result;
    };
    const result = tail.then(() => (lock ? lock(apply) : apply()));
    tail = result.catch(() => undefined);
    return result;
  }
  return { read, update };
}
function normalizeConnectorBindings(data: unknown): unknown {
  if (!record(data) || !Array.isArray(data.connectorBindings)) return data;
  return {
    ...data,
    connectorBindings: data.connectorBindings.map((item: unknown) => {
      if (!record(item) || !("organization" in item)) return item;
      const { organization, ...binding } = item;
      if (binding.org !== undefined && binding.org !== organization)
        throw new Error("Invalid organization data. Restore the profile from a backup.");
      return { ...binding, org: organization };
    }),
  };
}

export function makeRepository(
  storage: { read(): Promise<unknown>; write(directory: Directory): Promise<void> },
  lock?: Lock,
) {
  return makeSectionRepository(
    storage,
    (data) => {
      if (data === null) return emptyDirectory();
      const normalized = normalizeConnectorBindings(data);
      if (!valid(normalized))
        throw new Error("Invalid organization data. Restore the profile from a backup.");
      return normalized;
    },
    lock,
  );
}
