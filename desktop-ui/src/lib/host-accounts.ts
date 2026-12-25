import { invoke } from "@tauri-apps/api/core";
import { type Account, saveAccount, setArchived } from "../features/organizations/policy";
import { readDirectory, updateDirectory } from "../features/organizations/store";
import { ORGS } from "./orgs";
import { textError } from "./translation.ts";

type Input = {
  id?: string;
  org: string;
  label: string;
  service: string;
  identity?: string;
  scope?: string;
  kind: string;
  secret?: string;
};
export async function accountCommand(command: string, args: Record<string, unknown>) {
  if (command === "local_vault_status" || command === "local_vault_action") {
    const store = await invoke<{ initialized: boolean; locked: boolean; count: number }>(
      "vault_control",
      { action: command === "local_vault_status" ? "status" : args.action },
    );
    return { store: { ...store, encryptedItems: store.count }, migrated: store.count, pending: [] };
  }
  const dir = await readDirectory();
  const visible = new Set(ORGS.map((o) => o.id));
  if (command === "vault_accounts")
    return dir.accounts
      .filter(
        (a) =>
          visible.has(a.owner) &&
          (args.org === "all" || args.org === a.owner || a.scope.includes(String(args.org))),
      )
      .map((a) => ({
        id: a.id,
        org: a.owner,
        service: a.service,
        label: a.label,
        scope: a.serviceScope ?? "",
        identity: a.identity ?? "",
        kind: a.connectionKind ?? a.kind ?? "api-key",
        archived: !!a.archived,
        hasSecret:
          !a.needsReconnect &&
          !!(a.secretRef || a.kind === "oauth" || (a.kind === "session" && !a.connectionKind)),
      }));
  if (command === "archive_vault_account") {
    return updateDirectory((current) => {
      const a = current.accounts.find(
        (a) => a.id === args.id && a.owner === args.org && visible.has(a.owner),
      );
      if (!a || typeof args.archived !== "boolean")
        throw textError((t) => t("Check the account to manage.", "관리할 계정을 확인해 주세요."));
      return setArchived(current, a.id, args.archived);
    });
  }
  const input = args.input as Input;
  if (
    !input ||
    !visible.has(input.org) ||
    !input.service?.trim() ||
    !input.label?.trim() ||
    !["api-key", "password", "cli", "subscription", "browser", "oauth", "session"].includes(
      input.kind,
    )
  )
    throw textError((t) =>
      t(
        "Check the account name, service and organization.",
        "계정 이름, 서비스, 조직을 확인해 주세요.",
      ),
    );
  const old = input.id
    ? dir.accounts.find((a) => a.id === input.id && a.owner === input.org)
    : undefined;
  if (input.id && !old)
    throw textError((t) =>
      t("Open it again and check the account.", "다시 열어서 계정을 확인해 주세요."),
    );
  const managed = old?.kind === "oauth" || (old?.kind === "session" && !old.connectionKind);
  if (managed && (input.secret || input.service !== old?.service))
    throw textError((t) =>
      t(
        "Connect the account again with the sign-in service.",
        "인증 서비스에서 계정을 다시 연결해 주세요.",
      ),
    );
  const kind: Account["kind"] =
    input.kind === "api-key" || input.kind === "password" ? input.kind : (old?.kind ?? "session");
  const id = old?.id ?? crypto.randomUUID();
  const next: Account = {
    ...old,
    id,
    kind,
    label: input.label,
    owner: input.org,
    service: input.service,
    scope: old?.scope ?? [input.org],
    identity: input.identity ?? "",
    serviceScope: input.scope ?? "",
    connectionKind: managed ? undefined : input.kind,
  };
  if (input.secret) {
    if (!["password", "api-key"].includes(input.kind))
      throw textError((t) =>
        t(
          "Secret values can't be saved directly on this account.",
          "이 계정에는 비밀 값을 직접 저장할 수 없어요.",
        ),
      );
    next.secretRef = crypto.randomUUID();
    await invoke("store_key", { id: next.secretRef, value: input.secret });
    next.needsReconnect = false;
  }
  return updateDirectory((current) => {
    if (JSON.stringify(current.accounts.find((a) => a.id === id)) !== JSON.stringify(old))
      throw textError((t) =>
        t(
          "The account was changed in another window. Open it again.",
          "다른 창에서 계정을 변경했어요. 다시 열어 주세요.",
        ),
      );
    return saveAccount(current, next);
  });
}
