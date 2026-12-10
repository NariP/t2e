import { invoke } from "@tauri-apps/api/core";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { EnvImport } from "./EnvImport";
import GitProfiles from "./GitProfiles";
import { VaultControls } from "./VaultControls";
import {
  type Account,
  type Directory,
  type Organization,
  addOrganization,
  applyAccountEdit,
  changeOrganization,
  decideKey,
  rememberKey,
  saveAccount,
  setArchived,
} from "./policy";
import { selectOrganization, updateDirectory, useDirectory } from "./store";

import { type Language, OrganizationLanguage, useText } from "./language";

type Report = (message: string) => void;

function OrganizationForm({
  row,
  done,
  report,
}: { row?: Organization; done: () => void; report: Report }) {
  const t = useText();
  const [name, setName] = useState(row?.name ?? "");
  const [color, setColor] = useState(row?.color ?? "#487b69");
  const input = useId();
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    await attempt(
      async () => {
        await updateDirectory((s) =>
          row
            ? changeOrganization(s, row.id, name, color)
            : addOrganization(s, crypto.randomUUID(), name),
        );
        done();
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <form onSubmit={submit}>
      <Label htmlFor={input}>{t("Organization name", "조직 이름")}</Label>
      <Input
        id={input}
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={120}
        required
      />
      {row && (
        <Label>
          {t("Color", "색상")}{" "}
          <Input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </Label>
      )}
      <Button disabled={busy} type="submit">
        {row ? t("Save changes", "변경 저장") : t("Create organization", "조직 만들기")}
      </Button>
      <Button variant="ghost" onClick={done}>
        {t("Cancel", "취소")}
      </Button>
    </form>
  );
}

export function KeyEditor({ account, onClose }: { account?: Account; onClose?: () => void }) {
  const t = useText();
  const { directory, error } = useDirectory();
  const [status, setStatus] = useState("");
  if (!directory) return <output>{error ?? t("Loading accounts…", "계정 불러오는 중…")}</output>;
  return (
    <AccountForm
      directory={directory}
      account={account}
      done={() => {
        setStatus(t("Account saved", "계정을 저장했어요"));
        onClose?.();
      }}
      status={status}
    />
  );
}

function AccountForm({
  directory,
  account,
  done,
  status,
}: { directory: Directory; account?: Account; done: () => void; status: string }) {
  const [id] = useState(() => account?.id ?? crypto.randomUUID());
  const t = useText();
  const [kind, setKind] = useState<NonNullable<Account["kind"]>>(account?.kind ?? "api-key");
  const [name, setName] = useState(account?.label ?? "");
  const [service, setService] = useState(account?.service ?? "");
  const [owner, setOwner] = useState(account?.owner ?? directory.current ?? "");
  const [scope, setScope] = useState(
    account?.scope ?? (directory.current ? [directory.current] : []),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const valid = Boolean(name.trim() && service.trim() && owner);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const row: Account = {
          id,
          secretRef: account?.secretRef,
          label: name,
          service,
          owner,
          scope,
          kind,
          archived: account?.archived ?? false,
          needsReconnect: account?.needsReconnect ?? false,
        };
        saveAccount(directory, row);
        const value = secret.current?.value;
        if (value) {
          const secretRef = account ? crypto.randomUUID() : id;
          await invoke("store_key", { id: secretRef, value });
          row.secretRef = secretRef;
          row.needsReconnect = false;
        }
        if (secret.current) secret.current.value = "";
        await updateDirectory((s) =>
          applyAccountEdit(
            s,
            account,
            directory.organizations.map((o) => o.id),
            row,
          ),
        );
        done();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <form onSubmit={submit}>
      <Label>
        {t("Account name", "계정 이름")}{" "}
        <Input value={name} onChange={(e) => setName(e.target.value)} required />
      </Label>
      <Label>
        {t("Service", "서비스")}{" "}
        <Input
          disabled={account?.kind === "session"}
          value={service}
          onChange={(e) => setService(e.target.value)}
          required
        />
      </Label>
      <Label>
        {t("Owner", "소속 조직")}{" "}
        <Select
          value={owner}
          required
          onChange={(e) => {
            const next = e.target.value;
            setOwner(next);
            if (!scope.length && next) setScope([next]);
          }}
        >
          <option value="">{t("Choose organization", "조직 선택")}</option>
          {directory.organizations.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
            </option>
          ))}
        </Select>
      </Label>
      <Label>
        {t("Credential type", "자격 종류")}{" "}
        <Select
          disabled={account?.kind === "session"}
          value={kind}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "api-key" || v === "password" || v === "oauth") setKind(v);
          }}
        >
          {account?.kind === "session" && (
            <option value="session">{t("Provider session", "공급자 세션")}</option>
          )}
          <option value="api-key">API key</option>
          <option value="password">{t("Password", "비밀번호")}</option>
          <option value="oauth">OAuth token</option>
        </Select>
      </Label>
      <fieldset>
        <legend>{t("Allowed organizations", "사용 범위")}</legend>
        {directory.organizations.map((org) => (
          <Label key={org.id}>
            <Input
              type="checkbox"
              checked={scope.includes(org.id)}
              onChange={(e) =>
                setScope(
                  e.target.checked ? [...scope, org.id] : scope.filter((id) => id !== org.id),
                )
              }
            />
            {org.name}
          </Label>
        ))}
      </fieldset>
      <Label>
        {account?.kind === "session"
          ? t("Reconnect in the provider’s account panel.", "공급자 계정 패널에서 다시 연결하세요.")
          : account
            ? t("Replace secret", "비밀 값 교체")
            : t("Secret value", "비밀 값")}{" "}
        <Input
          type="password"
          disabled={account?.kind === "session"}
          hidden={account?.kind === "session"}
          ref={secret}
          autoComplete="new-password"
          required={!account || account.needsReconnect}
        />
      </Label>
      <Button type="submit" disabled={busy || !valid}>
        {t("Save account", "계정 저장")}
      </Button>
      {(error || status) && <output>{error || status}</output>}
    </form>
  );
}

function DefaultKeys({ directory, report }: { directory: Directory; report: Report }) {
  const t = useText();
  const org = directory.current;
  if (!org) return null;
  const eligible = directory.accounts.filter(
    (row) => !row.archived && !row.needsReconnect && row.scope.includes(org),
  );
  const services = [...new Set(eligible.map((row) => row.service))];
  return (
    <>
      {services.map((service) => {
        const current = decideKey(directory, org, service);
        return (
          <Label key={service}>
            {service} {t("default key", "기본 키")}
            <Select
              value={current.kind === "ready" ? current.id : ""}
              onChange={(e) => {
                const id = e.target.value;
                void updateDirectory((s) => rememberKey(s, org, service, id)).catch((e) =>
                  report(String(e)),
                );
              }}
            >
              <option value="" disabled>
                {t("Choose an account", "계정 선택")}
              </option>
              {eligible
                .filter((row) => row.service === service)
                .map((row) => (
                  <option value={row.id} key={row.id}>
                    {row.label} · {directory.organizations.find((o) => o.id === row.owner)?.name} ·{" "}
                    {row.id.slice(0, 8)}
                  </option>
                ))}
            </Select>
          </Label>
        );
      })}
    </>
  );
}

type Editor =
  | { kind: "organization"; row?: Organization }
  | { kind: "account"; row?: Account }
  | null;

export default function Panel({ language }: { language?: Language } = {}) {
  return (
    <OrganizationLanguage.Provider value={language ?? null}>
      <OrganizationSettings />
    </OrganizationLanguage.Provider>
  );
}
function OrganizationSettings() {
  const t = useText();
  const { directory, error } = useDirectory();
  const [archived, showArchived] = useState(false);
  const [editor, setEditor] = useState<Editor>(null);
  const [notice, setNotice] = useState("");
  if (!directory)
    return <output>{error ?? t("Loading organizations…", "조직 불러오는 중…")}</output>;
  const current = directory.current;
  const accounts = directory.accounts.filter(
    (account) =>
      Boolean(account.archived) === archived &&
      (!current || account.scope.includes(current) || account.owner === current),
  );
  return (
    <section aria-label={t("Organization settings", "조직 설정")}>
      <Card>
        <CardHeader>
          <CardTitle>{t("Organizations", "조직")}</CardTitle>
        </CardHeader>
        <CardContent>
          <Label>
            {t("Working organization", "작업 조직")}{" "}
            <Select
              value={current ?? ""}
              onChange={(e) =>
                void selectOrganization(e.target.value || null).catch((err) =>
                  setNotice(String(err)),
                )
              }
            >
              <option value="">{t("All organizations", "전체 조직")}</option>
              {directory.organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </Select>
          </Label>
          <ul>
            {directory.organizations.map((org) => (
              <li key={org.id}>
                <span style={{ color: org.color }} aria-hidden="true">
                  ●{" "}
                </span>
                {org.name}{" "}
                <Button
                  variant="ghost"
                  onClick={() => setEditor({ kind: "organization", row: org })}
                >
                  {t(`Edit ${org.name}`, `${org.name} 편집`)}
                </Button>
              </li>
            ))}
          </ul>
          <Button onClick={() => setEditor({ kind: "organization" })}>
            {t("New organization", "새 조직")}
          </Button>
          {editor?.kind === "organization" &&
            (!editor.row || directory.organizations.some((o) => o.id === editor.row?.id)) && (
              <OrganizationForm
                key={editor.row?.id ?? "new"}
                row={editor.row}
                done={() => {
                  setEditor(null);
                  setNotice("");
                }}
                report={setNotice}
              />
            )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Service accounts", "서비스 계정")}</CardTitle>
        </CardHeader>
        <CardContent>
          <Label>
            <Input
              type="checkbox"
              checked={archived}
              onChange={(e) => showArchived(e.target.checked)}
            />
            {t("Archived accounts", "보관한 계정")}
          </Label>
          <ul>
            {accounts.map((account) => (
              <li key={account.id}>
                {account.needsReconnect && (
                  <strong>{t("Reconnect required", "재연결 필요")} · </strong>
                )}
                {account.label} · {account.service} ·{" "}
                {directory.organizations.find((org) => org.id === account.owner)?.name}{" "}
                <Button
                  variant="ghost"
                  onClick={() => setEditor({ kind: "account", row: account })}
                >
                  {t(`Edit ${account.label}`, `${account.label} 편집`)}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void updateDirectory((s) =>
                      setArchived(s, account.id, !account.archived),
                    ).catch((e) => setNotice(String(e)))
                  }
                >
                  {account.archived ? t("Restore", "복원") : t("Archive", "보관")}
                </Button>
              </li>
            ))}
          </ul>
          <Button onClick={() => setEditor({ kind: "account" })}>
            {t("Add API key", "API 키 추가")}
          </Button>
          {editor?.kind === "account" &&
            (!editor.row || directory.accounts.some((a) => a.id === editor.row?.id)) && (
              <>
                <KeyEditor
                  key={editor.row?.id ?? "new"}
                  account={editor.row}
                  onClose={() => {
                    setEditor(null);
                    setNotice(t("Account saved", "계정을 저장했어요"));
                  }}
                />
                <Button variant="ghost" onClick={() => setEditor(null)}>
                  {t("Cancel", "취소")}
                </Button>
              </>
            )}
          <VaultControls />
          {current && <EnvImport key={current} organization={current} />}
          <DefaultKeys directory={directory} report={setNotice} />
        </CardContent>
      </Card>
      <GitProfiles directory={directory} key={current ?? ""} />
      {notice && <output>{notice}</output>}
    </section>
  );
}
