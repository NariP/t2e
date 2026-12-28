import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorLine } from "@/components/ui/error-line";
import { Select } from "@/components/ui/select";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, ChevronRight, KeyRound, Plus, RefreshCw, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EnvImport } from "./env-import";
import { FigmaConnectionPanel } from "./figma-connection";
import { GoogleConnect } from "./google-connect";
import { LocalConnector } from "./local-connector";
import { PasswordImport } from "./password-import";
import { Input } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { VaultStorage } from "./vault-storage";
import {
  type VaultMode,
  emptyAccountMessage,
  failedVault,
  failedVaultWork,
  vaultNotes,
  vaultOrgName,
  vaultText,
} from "./vault-text";
import "@/vault.css";
import type { Connector } from "@/lib/connector-spec";
import { type Account, type ResourceResult, VaultAccountCard } from "./vault-account-card";
type Identity = {
  identity: string;
  label: string;
  scope: string;
  status: string;
};
type Draft = {
  id?: string;
  service: string;
  label: string;
  identity: string;
  scope: string;
  kind: string;
  secret: string;
};
const NO_CONNECTOR: Connector = {
  schemaVersion: 1,
  id: "",
  name: "",
  adapter: "",
  url: "",
  capabilities: [],
};
const kinds = (t: Text) => [
  { value: "oauth", label: t("Sign in with Google", "Google 로그인") },
  { value: "password", label: t("Saved password", "저장 비밀번호") },
  { value: "cli", label: t("CLI sign-in on this Mac", "이 Mac의 CLI 로그인") },
  { value: "api-key", label: t("Stored API key", "API 키 보관") },
  { value: "browser", label: t("Browser account", "브라우저 계정") },
  { value: "subscription", label: t("Subscription sign-in on this Mac", "이 Mac의 구독 로그인") },
];
const defaultService = { id: "github", name: "GitHub", example: "username@github.com" };
const serviceLabels = (
  t: Text,
): Record<string, { identity?: string; placeholder?: string; scope: string }> => ({
  sentry: {
    identity: t("Sentry organization/project (optional)", "Sentry 조직/프로젝트 (선택)"),
    scope: t("Sentry organization/project (optional)", "Sentry 조직/프로젝트 (선택)"),
  },
  clarity: {
    identity: t(
      "Clarity project ID (to distinguish accounts)",
      "Clarity 프로젝트 ID (계정 구분용)",
    ),
    scope: t("Clarity project ID (to distinguish accounts)", "Clarity 프로젝트 ID (계정 구분용)"),
  },
  oci: {
    identity: t("OCI profile", "OCI 프로필"),
    scope: t("Tenancy or compartment OCID", "테넌시 또는 컴파트먼트 OCID"),
  },
  [defaultService.id]: {
    identity: t("{name} user@host", "{name} 사용자@호스트", { name: defaultService.name }),
    placeholder: defaultService.example,
    scope: t("Repository owner / organization (optional)", "저장소 소유자 / 조직 (선택)"),
  },
  gcp: { scope: t("Project ID (optional)", "프로젝트 ID (선택)") },
});

function defaultKind(mode: VaultMode, service: string, adapter?: string) {
  if (mode === "secrets") return service === "saved-password" ? "password" : "api-key";
  if (adapter === "cli" || adapter === "subscription") return adapter;
  return "browser";
}

export function VaultPanel({
  org,
  onOpenBrowser,
  mode = "accounts",
  initialService,
}: {
  org: string;
  onOpenBrowser: (url: string) => void;
  mode?: "accounts" | "secrets";
  initialService?: string;
}) {
  const t = useText();
  const vt = vaultText(t, mode);
  const notes = vaultNotes(t);
  const orgName = (value?: string) => vaultOrgName(t, value);
  const [rawCatalog, setConnectors] = useState<Connector[]>();
  const connectors = useConnectorCatalog(rawCatalog);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [service, setService] = useState(
    initialService || (mode === "secrets" ? "minimax" : defaultService.id),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [discovered, setDiscovered] = useState<Identity[]>([]);
  const [discoveryNote, setDiscoveryNote] = useState("");
  const [search, setSearch] = useState("");
  const [detailSearch, setDetailSearch] = useState("");
  const [managing, setManaging] = useState(!!initialService);
  const [seenInitial, setSeenInitial] = useState(initialService);
  const [results, setResults] = useState<Record<string, ResourceResult>>({});
  const [accountErrors, setAccountErrors] = useState<Record<string, string>>({});
  const generation = useRef(0);
  const loadedVersion = useRef(0);
  const available = connectors.filter((c) => !c.org || org === "all" || c.org === org);
  let wantedService = service;
  if (seenInitial !== initialService) {
    setSeenInitial(initialService);
    if (initialService) {
      wantedService = initialService;
      setManaging(true);
    }
  }
  if (!available.some((c) => c.id === wantedService))
    wantedService = available[0]?.id || defaultService.id;
  if (wantedService !== service) setService(wantedService);
  const found = connectors.find((c) => c.id === service) || connectors[0];
  const selected = found || NO_CONNECTOR;
  const [seenOrg, setSeenOrg] = useState(org);
  if (seenOrg !== org) {
    setSeenOrg(org);
    setDraft(null);
    setDiscovered([]);
    setDiscoveryNote("");
    setResults({});
    setAccountErrors({});
    setError("");
    setBusy(false);
    setAccounts([]);
  }
  useEffect(() => {
    const counter = generation;
    const version = ++counter.current;
    if (nativeWorkspace) {
      void Promise.all([call("vault_accounts", { org }), call("connector_catalog")])
        .then(([items, catalog]) => {
          if (counter.current === version) {
            setAccounts(items);
            setConnectors(catalog);
          }
        })
        .catch((e) => {
          if (counter.current === version) setError(errorMessage(e, failedVault));
        });
    }
    loadedVersion.current = version;
    return () => {
      counter.current++;
    };
  }, [org]);
  signals.vaultChange.useOn(() => {
    if (!nativeWorkspace) return;
    const version = loadedVersion.current;
    void call("vault_accounts", { org })
      .then((items) => {
        if (generation.current === version) setAccounts(items);
      })
      .catch((e) => {
        if (generation.current === version) setError(errorMessage(e, failedVault));
      });
  });
  async function action(fn: () => Promise<void>) {
    const version = generation.current;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await fn();
      },
      (e) => {
        if (version === generation.current) setError(errorMessage(e, failedVault));
      },
      () => {
        if (version === generation.current) setBusy(false);
      },
    );
  }
  function queryAccount(account: Account) {
    void action(async () => {
      const version = generation.current;
      await attempt(
        async () => {
          const result = await call("connector_resources", {
            org: account.org,
            id: account.id,
          });
          if (version === generation.current) {
            setResults((old) => ({ ...old, [account.id]: result }));
            setAccountErrors((old) => ({ ...old, [account.id]: "" }));
          }
        },
        (e) => {
          if (version === generation.current) {
            setResults((old) => {
              const next = { ...old };
              delete next[account.id];
              return next;
            });
            setAccountErrors((old) => ({
              ...old,
              [account.id]: errorMessage(e, failedVaultWork),
            }));
          }
        },
      );
    });
  }
  function toggleArchive(account: Account) {
    void action(async () => {
      const version = generation.current;
      await call("archive_vault_account", {
        org: account.org,
        id: account.id,
        archived: !account.archived,
      });
      const items = await call("vault_accounts", { org });
      if (version === generation.current) setAccounts(items);
    });
  }
  function chooseService(id: string) {
    setDetailSearch("");
    generation.current++;
    setService(id);
    setDraft(null);
    setDiscovered([]);
    setDiscoveryNote("");
    setError("");
    setBusy(false);
  }
  function addAccount(identity?: Identity) {
    setDraft({
      service,
      label: identity?.label || "",
      identity: identity?.identity || "",
      scope: identity?.scope || "",
      kind: defaultKind(mode, service, selected.adapter),
      secret: "",
    });
  }
  const matchesView = (a: Account) =>
    a.archived === showArchived &&
    ["api-key", "password"].includes(a.kind) === (mode === "secrets");
  const visible = accounts.filter(
    (a) =>
      matchesView(a) &&
      a.service === service &&
      `${a.label} ${a.identity} ${a.scope}`.toLowerCase().includes(detailSearch.toLowerCase()),
  );
  const accountRows = accounts.filter(
    (a) =>
      matchesView(a) &&
      `${a.label} ${a.identity} ${a.org} ${connectors.find((c) => c.id === a.service)?.name || a.service}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const details = (
    <div className="account-details">
      {!nativeWorkspace && <p className="workspace-notice">{notes.macStore}</p>}
      {org === "all" && <p className="vault-note">{notes.allTags}</p>}
      <div className="account-service-select">
        <span>{t("Service", "서비스")}</span>
        <Select
          label={t("Choose service", "서비스 선택")}
          value={service}
          onValueChange={chooseService}
          options={available.map((item) => ({ value: item.id, label: item.name }))}
        />
      </div>
      {["gmail", "google-calendar"].includes(service) && (
        <GoogleConnect
          service={service as "gmail" | "google-calendar"}
          org={org}
          onConnected={() =>
            void call("vault_accounts", { org })
              .then(setAccounts)
              .catch((e) => setError(errorMessage(e, failedVaultWork)))
          }
        />
      )}
      {selected.adapter === "local" && <LocalConnector key={service} service={service} org={org} />}
      {!found && (
        <p className="vault-note">
          {t("No services to connect.", "연결할 수 있는 서비스가 없습니다.")}
        </p>
      )}
      {found && (
        <>
          <div className="connector-heading">
            <div>
              <h2>{selected.name}</h2>
              <p>{selected.capabilities.join(" · ")}</p>
            </div>
            <div>
              <Button
                variant="ghost"
                disabled={
                  !nativeWorkspace ||
                  busy ||
                  selected.adapter === "local" ||
                  service === "saved-password" ||
                  service === "env-secret"
                }
                onClick={() =>
                  void action(async () => {
                    onOpenBrowser(selected.url);
                  })
                }
              >
                {t("Open browser", "브라우저 열기")}
                <ArrowUpRight size={15} />
              </Button>
              {selected.adapter === "cli" && (
                <Button
                  variant="outline"
                  disabled={!nativeWorkspace || busy}
                  onClick={() =>
                    void action(async () => {
                      const version = generation.current;
                      const result = await call("discover_connector", { service });
                      if (version === generation.current) {
                        setDiscovered(result.identities);
                        setDiscoveryNote(result.message);
                      }
                    })
                  }
                >
                  <RefreshCw size={15} />
                  {t("Find sign-ins", "로그인 찾기")}
                </Button>
              )}
              <Button
                disabled={!nativeWorkspace || org === "all" || busy || selected.adapter === "local"}
                onClick={() => addAccount()}
              >
                <Plus size={16} />
                {vt.add}
              </Button>
            </div>
          </div>
          {service === "figma" && <FigmaConnectionPanel />}
          <ErrorLine>{error}</ErrorLine>
          {busy && <output className="vault-note">{t("Checking…", "확인 중…")}</output>}
          {discoveryNote && (
            <div className="discovered-accounts">
              <p>{discoveryNote}</p>
              {discovered.map((identity) => (
                <div key={identity.identity}>
                  <div>
                    <strong>{identity.label}</strong>
                    <span>
                      {identity.identity} · {identity.status}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={org === "all" || busy}
                    onClick={() => addAccount(identity)}
                  >
                    {vt.addThis}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <label className="connector-search vault-detail-search">
            <Search size={16} />
            <Input
              aria-label={t("Search stored items", "보관 항목 검색")}
              placeholder={t("Search by name, account or site", "이름, 계정 또는 사이트 검색")}
              value={detailSearch}
              onChange={(e) => setDetailSearch(e.target.value)}
            />
          </label>
          <div className="vault-list-heading">
            <h3>{vt.heading(visible.length)}</h3>
            <Button variant="ghost" size="xs" onClick={() => setShowArchived((value) => !value)}>
              {showArchived
                ? t("Accounts in use", "사용 중인 계정")
                : t("Archived accounts", "보관한 계정")}
            </Button>
          </div>
          {visible.length === 0 && (
            <div className="vault-empty">
              <KeyRound size={25} />
              <p>
                {showArchived
                  ? t("No archived accounts.", "보관한 계정이 없습니다.")
                  : t("No accounts yet.", "등록된 계정이 없습니다.")}
              </p>
              <span>{selected.adapter === "cli" ? notes.findSignIns : notes.nameAccounts}</span>
            </div>
          )}
          <div className="vault-accounts">
            {visible.map((account) => (
              <VaultAccountCard
                key={account.id}
                account={account}
                result={results[account.id]}
                error={accountErrors[account.id]}
                busy={busy}
                canQuery={
                  (account.kind === "cli" && selected.adapter === "cli") ||
                  (account.kind === "api-key" && !!selected.api?.resources)
                }
                onEdit={() => setDraft({ ...account, secret: "" })}
                onQuery={() => queryAccount(account)}
                onArchive={() => toggleArchive(account)}
              />
            ))}
          </div>
          <p className="vault-note">{notes.browserNote}</p>
        </>
      )}
    </div>
  );
  const draftOrg = draft?.id ? accounts.find((a) => a.id === draft.id)?.org : org;
  const labels = serviceLabels(t)[service];
  const accountHint = t("Account identifier", "계정 구분 정보");
  return (
    <section className="vault-panel">
      <VaultStorage org={org} />
      <div className="tool-pane account-overview">
        <div className="tool-controls">
          <Button
            variant="outline"
            disabled={!nativeWorkspace || org === "all"}
            onClick={() => addAccount()}
          >
            <Plus size={15} />
            {t("Add", "추가")}
          </Button>
          <Button variant="ghost" onClick={() => setManaging(true)}>
            {vt.manage}
          </Button>
          <Button
            variant="ghost"
            aria-pressed={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived
              ? t("Items in use", "사용 중인 항목")
              : t("Archived items", "보관한 항목")}
          </Button>
        </div>
        <label className="connector-search">
          <Search size={16} />
          <Input
            aria-label={t("Search accounts and vault", "계정·금고 검색")}
            placeholder={t("Search by name or service", "이름 또는 서비스 검색")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {!nativeWorkspace && <p className="vault-note">{notes.macAccounts}</p>}
        {org === "all" && <p className="vault-note">{notes.chooseTag}</p>}
        <ErrorLine>{error}</ErrorLine>
        <div className="connector-rows account-rows">
          {accountRows.map((account) => (
            <article key={account.id}>
              <div>
                <strong>{account.label}</strong>
                <small>
                  {connectors.find((c) => c.id === account.service)?.name || account.service} ·{" "}
                  {orgName(account.org)}
                  {account.identity ? ` · ${account.identity}` : ""}
                </small>
              </div>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("Manage {name}", "{name} 관리", { name: account.label })}
                onClick={() => {
                  chooseService(account.service);
                  setManaging(true);
                }}
              >
                <ChevronRight />
              </Button>
            </article>
          ))}
        </div>
        {!accountRows.length && (
          <p className="account-empty">{emptyAccountMessage(t, search, showArchived, mode)}</p>
        )}
        <Dialog open={managing} onOpenChange={setManaging}>
          <DialogContent className="account-management-dialog">
            <DialogHeader>
              <DialogTitle>
                {vt.manage}
                <span className="vault-org-badge">{orgName(org)}</span>
              </DialogTitle>
              <DialogDescription>{vt.manageHint}</DialogDescription>
            </DialogHeader>
            {mode === "secrets" ? (
              <Tabs defaultValue="stored" className="vault-management-tabs">
                <TabsList
                  className="app-tabbar"
                  aria-label={t("Stored items menu", "보관함 관리 메뉴")}
                >
                  <TabsTrigger value="stored">{t("Saved items", "저장 항목")}</TabsTrigger>
                  <TabsTrigger value="passwords">
                    {t("Import passwords", "비밀번호 가져오기")}
                  </TabsTrigger>
                  <TabsTrigger value="keys">{t("Import keys", "키 가져오기")}</TabsTrigger>
                </TabsList>
                <TabsContent value="stored" className="vault-dialog-body">
                  {details}
                </TabsContent>
                <TabsContent value="passwords" className="vault-dialog-body">
                  <PasswordImport org={org} />
                </TabsContent>
                <TabsContent value="keys" className="vault-dialog-body">
                  <EnvImport org={org} />
                </TabsContent>
              </Tabs>
            ) : (
              <div className="vault-dialog-body">{details}</div>
            )}
          </DialogContent>
        </Dialog>
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
      >
        <DialogContent className="vault-edit-dialog">
          <DialogHeader>
            <DialogTitle>{draft?.id ? vt.edit : vt.add}</DialogTitle>
            <DialogDescription>
              {selected.name} · {orgName(draftOrg)}
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="workspace-form"
              onSubmit={(event) => {
                event.preventDefault();
                const payload = {
                  ...draft,
                  org: draftOrg,
                  secret: draft.secret || null,
                };
                void action(async () => {
                  const version = generation.current;
                  await call("save_vault_account", { input: payload });
                  const items = await call("vault_accounts", {
                    org,
                  });
                  if (version === generation.current) {
                    setAccounts(items);
                    setDraft(null);
                  }
                });
              }}
            >
              {!draft.id && (
                <div className="vault-field">
                  {t("Service", "서비스")}
                  <Select
                    label={t("Service to add", "등록할 서비스")}
                    value={draft.service}
                    options={available
                      .filter((c) => c.adapter !== "local")
                      .map((c) => ({ value: c.id, label: c.name }))}
                    onValueChange={(id) => {
                      setService(id);
                      const connector = connectors.find((c) => c.id === id);
                      setDraft({
                        ...draft,
                        service: id,
                        kind: defaultKind(mode, id, connector?.adapter),
                      });
                    }}
                  />
                </div>
              )}
              <label>
                {t("Account name", "계정 이름")}
                <Input
                  required
                  value={draft.label}
                  placeholder={t("e.g. For work", "예: 회사 업무용")}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                />
              </label>
              <div className="vault-field">
                {t("Connection method", "연결 방식")}
                <Select
                  label={t("Account connection method", "계정 연결 방식")}
                  value={draft.kind}
                  disabled={!!draft.id}
                  options={kinds(t).filter(
                    (k) =>
                      (k.value !== "oauth" || draft.kind === "oauth") &&
                      ["api-key", "password"].includes(k.value) === (mode === "secrets"),
                  )}
                  onValueChange={(kind) => setDraft({ ...draft, kind, secret: "" })}
                />
              </div>
              <label>
                {labels?.identity ?? t("Email or account ID", "이메일 또는 계정 ID")}
                <Input
                  value={draft.identity}
                  placeholder={labels?.placeholder ?? accountHint}
                  onChange={(e) => setDraft({ ...draft, identity: e.target.value })}
                />
              </label>
              <label>
                {labels?.scope ??
                  t("Team or project scope (optional)", "팀 또는 프로젝트 범위 (선택)")}
                <Input
                  value={draft.scope}
                  onChange={(e) => setDraft({ ...draft, scope: e.target.value })}
                />
              </label>
              {["api-key", "password"].includes(draft.kind) && (
                <label>
                  {draft.kind === "password" ? t("Password", "비밀번호") : t("API key", "API 키")}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={draft.secret}
                    placeholder={
                      draft.id
                        ? t("Enter a new key only to change it", "변경할 때만 새 키 입력")
                        : t("Saved in the T2E encrypted vault", "티투이 암호화 금고에 저장")
                    }
                    onChange={(e) => setDraft({ ...draft, secret: e.target.value })}
                  />
                </label>
              )}
              {draft.kind === "browser" && <p className="vault-note">{notes.browserAccount}</p>}
              <ErrorLine>{error}</ErrorLine>
              <Button type="submit" disabled={busy || !draft.label.trim()}>
                {busy ? t("Saving…", "저장 중…") : t("Save", "저장")}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
