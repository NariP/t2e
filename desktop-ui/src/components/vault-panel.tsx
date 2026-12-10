import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { ALL, tagLabel } from "@/lib/orgs";
import { PROVIDERS, providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, ChevronRight, KeyRound, Plus, RefreshCw, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import builtin from "../../connectors/registry.json";
import { EnvImport } from "./env-import";
import { GoogleConnect } from "./google-connect";
import { LocalConnector } from "./local-connector";
import { PasswordImport } from "./password-import";
import { Input } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { VaultStorage } from "./vault-storage";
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
const NO_CONNECTOR: Connector = { id: "", name: "", adapter: "", url: "", capabilities: [] };
const orgName = (value?: string) => (value === ALL ? "전체" : value && tagLabel(value));
const kinds = [
  { value: "oauth", label: "Google 로그인" },
  { value: "password", label: "저장 비밀번호" },
  { value: "cli", label: "이 Mac의 CLI 로그인" },
  { value: "api-key", label: "API 키 보관" },
  { value: "browser", label: "브라우저 계정" },
  { value: "subscription", label: "이 Mac의 구독 로그인" },
];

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
  const [connectors, setConnectors] = useState<Connector[]>(builtin as Connector[]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [figmaStatus, setFigmaStatus] = useState<Record<string, string> | null>(null);
  const [service, setService] = useState(
    initialService || (mode === "secrets" ? "minimax" : "github"),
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
  if (!available.some((c) => c.id === wantedService)) wantedService = available[0]?.id || "github";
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
      void Promise.all([
        call<Account[]>("vault_accounts", { org }),
        call<Connector[]>("connector_catalog"),
      ])
        .then(([items, catalog]) => {
          if (counter.current === version) {
            setAccounts(items);
            setConnectors(catalog);
          }
        })
        .catch((e) => {
          if (counter.current === version) setError(errorMessage(e, "금고를 불러오지 못했어요."));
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
    void call<Account[]>("vault_accounts", { org })
      .then((items) => {
        if (generation.current === version) setAccounts(items);
      })
      .catch((e) => {
        if (generation.current === version) setError(errorMessage(e, "금고를 불러오지 못했어요."));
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
        if (version === generation.current) setError(errorMessage(e, "금고를 불러오지 못했어요."));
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
          const result = await call<ResourceResult>("connector_resources", {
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
              [account.id]: errorMessage(e, "금고 작업을 마치지 못했어요."),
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
      const items = await call<Account[]>("vault_accounts", { org });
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
      kind:
        mode === "secrets"
          ? service === "saved-password"
            ? "password"
            : "api-key"
          : ["cli", "subscription"].includes(selected.adapter)
            ? selected.adapter
            : "browser",
      secret: "",
    });
  }
  const visible = accounts.filter(
    (a) =>
      a.service === service &&
      `${a.label} ${a.identity} ${a.scope}`.toLowerCase().includes(detailSearch.toLowerCase()) &&
      a.archived === showArchived &&
      ["api-key", "password"].includes(a.kind) === (mode === "secrets"),
  );
  const accountRows = accounts.filter(
    (a) =>
      ["api-key", "password"].includes(a.kind) === (mode === "secrets") &&
      a.archived === showArchived &&
      `${a.label} ${a.identity} ${a.org} ${connectors.find((c) => c.id === a.service)?.name || a.service}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const details = (
    <div className="account-details">
      {!nativeWorkspace && (
        <p className="workspace-notice">
          계정과 키 저장, 로그인 확인은 T2E Mac 앱에서 이용해 주세요.
        </p>
      )}
      {org === "all" && (
        <p className="vault-note">
          모든 계정 태그의 계정을 보고 있습니다. 계정을 등록하려면 이 화면에서 계정 태그를
          선택하세요.
        </p>
      )}
      <div className="account-service-select">
        <span>서비스</span>
        <Select
          label="서비스 선택"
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
            void call<Account[]>("vault_accounts", { org })
              .then(setAccounts)
              .catch((e) => setError(errorMessage(e, "금고 작업을 마치지 못했어요.")))
          }
        />
      )}
      {selected.adapter === "local" && <LocalConnector key={service} service={service} org={org} />}
      {!found && <p className="vault-note">연결할 수 있는 서비스가 없습니다.</p>}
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
                브라우저 열기
                <ArrowUpRight size={15} />
              </Button>
              {selected.adapter === "cli" && (
                <Button
                  variant="outline"
                  disabled={!nativeWorkspace || busy}
                  onClick={() =>
                    void action(async () => {
                      const version = generation.current;
                      const result = await call<{
                        identities: Identity[];
                        message: string;
                      }>("discover_connector", { service });
                      if (version === generation.current) {
                        setDiscovered(result.identities);
                        setDiscoveryNote(result.message);
                      }
                    })
                  }
                >
                  <RefreshCw size={15} />
                  로그인 찾기
                </Button>
              )}
              <Button
                disabled={!nativeWorkspace || org === "all" || busy || selected.adapter === "local"}
                onClick={() => addAccount()}
              >
                <Plus size={16} />
                {mode === "secrets" ? "보관 항목 추가" : "계정 등록"}
              </Button>
            </div>
          </div>
          {service === "figma" && (
            <div className="figma-connection">
              <h3>에이전트 연결</h3>
              <p>
                이 Mac의 Claude Code·Codex에 등록된 Figma 연결을 사용합니다. 태그 전환으로 Figma
                로그인 계정이 바뀌지는 않아요.
              </p>
              <Button
                variant="outline"
                disabled={!nativeWorkspace || busy}
                onClick={() =>
                  void action(async () => {
                    setFigmaStatus(await call<Record<string, string>>("figma_connection_status"));
                  })
                }
              >
                연결 상태 확인
              </Button>
              {PROVIDERS.map((provider) => (
                <div className="figma-provider" key={provider}>
                  <strong>{providerName(provider, true)}</strong>
                  <span>
                    {(
                      {
                        connected: "연결 확인",
                        authenticated: "로그인 확인 · 도구 호출 미검증",
                        login_required: "로그인 필요",
                        configured: "등록됨 · 인증 확인 필요",
                        disabled: "연결 꺼짐",
                        missing: "미등록",
                        unknown: "확인하지 못함",
                      } as Record<string, string>
                    )[figmaStatus?.[provider] || ""] || "확인 전"}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!nativeWorkspace || busy}
                    onClick={() =>
                      void action(async () => {
                        setFigmaStatus(
                          await call<Record<string, string>>("login_figma", {
                            provider,
                          }),
                        );
                      })
                    }
                  >
                    로그인
                  </Button>
                </div>
              ))}
              <p>
                로그인을 누르면 브라우저에서 계정과 접근 권한을 확인합니다. 연결 후 새 프로젝트
                대화에서 Figma 링크를 붙여 넣어 요청하세요.
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="workspace-error">
              {error}
            </p>
          )}
          {busy && <output className="vault-note">확인 중…</output>}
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
                    이 {mode === "secrets" ? "보관 항목 추가" : "계정 등록"}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <label className="connector-search vault-detail-search">
            <Search size={16} />
            <Input
              aria-label="보관 항목 검색"
              placeholder="이름, 계정 또는 사이트 검색"
              value={detailSearch}
              onChange={(e) => setDetailSearch(e.target.value)}
            />
          </label>
          <div className="vault-list-heading">
            <h3>
              {mode === "secrets" ? "보관 항목" : "계정"} {visible.length}
            </h3>
            <Button variant="ghost" size="xs" onClick={() => setShowArchived((value) => !value)}>
              {showArchived ? "사용 중인 계정" : "보관한 계정"}
            </Button>
          </div>
          {visible.length === 0 && (
            <div className="vault-empty">
              <KeyRound size={25} />
              <p>{showArchived ? "보관한 계정이 없습니다." : "등록된 계정이 없습니다."}</p>
              <span>
                {selected.adapter === "cli"
                  ? "‘로그인 찾기’로 이 Mac의 계정을 불러올 수 있어요."
                  : "계정마다 이름을 붙여 구분할 수 있어요."}
              </span>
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
          <p className="vault-note">
            브라우저 열기는 로그인 상태나 자동 조작을 보장하지 않습니다. 계정을 등록해도 에이전트의
            실행 계정이 자동 전환되지는 않습니다.
          </p>
        </>
      )}
    </div>
  );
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
            추가
          </Button>
          <Button variant="ghost" onClick={() => setManaging(true)}>
            {mode === "secrets" ? "보관함 관리" : "로그인 관리"}
          </Button>
          <Button
            variant="ghost"
            aria-pressed={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? "사용 중인 항목" : "보관한 항목"}
          </Button>
        </div>
        <label className="connector-search">
          <Search size={16} />
          <Input
            aria-label="계정·금고 검색"
            placeholder="이름 또는 서비스 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {!nativeWorkspace && (
          <p className="vault-note">계정 등록과 로그인 확인은 T2E Mac 앱에서 이용해 주세요.</p>
        )}
        {org === "all" && (
          <p className="vault-note">계정을 추가하려면 이 화면에서 계정 태그를 선택하세요.</p>
        )}
        {error && (
          <p role="alert" className="workspace-error">
            {error}
          </p>
        )}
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
                aria-label={`${account.label} 관리`}
                onClick={() => {
                  chooseService(account.service);
                  setManaging(true);
                }}
              >
                <ChevronRight size={17} />
              </Button>
            </article>
          ))}
        </div>
        {!accountRows.length && (
          <p className="account-empty">
            {search
              ? "검색 결과가 없어요."
              : showArchived
                ? "보관한 항목이 없어요."
                : mode === "secrets"
                  ? "저장한 키나 비밀번호가 없어요."
                  : "등록된 계정이 없어요. 추가하거나 로그인 관리에서 기존 로그인을 찾아보세요."}
          </p>
        )}
        <Dialog open={managing} onOpenChange={setManaging}>
          <DialogContent className="account-management-dialog">
            <DialogHeader>
              <DialogTitle>
                {mode === "secrets" ? "보관함 관리" : "로그인 관리"}
                <span className="vault-org-badge">{orgName(org)}</span>
              </DialogTitle>
              <DialogDescription>
                {mode === "secrets"
                  ? "키와 비밀번호는 이 Mac의 티투이 암호화 금고에 저장해요."
                  : "서비스별 계정과 연결 상태를 관리해요."}
              </DialogDescription>
            </DialogHeader>
            {mode === "secrets" ? (
              <Tabs defaultValue="stored" className="vault-management-tabs">
                <TabsList className="app-tabbar" aria-label="보관함 관리 메뉴">
                  <TabsTrigger value="stored">저장 항목</TabsTrigger>
                  <TabsTrigger value="passwords">비밀번호 가져오기</TabsTrigger>
                  <TabsTrigger value="keys">키 가져오기</TabsTrigger>
                </TabsList>
                <TabsContent value="stored" className="vault-dialog-body">
                  {details}
                </TabsContent>
                <TabsContent value="passwords" className="vault-dialog-body">
                  <PasswordImport
                    org={org}
                    onImported={() =>
                      void call<Account[]>("vault_accounts", { org }).then(setAccounts)
                    }
                  />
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
            <DialogTitle>
              {mode === "secrets"
                ? draft?.id
                  ? "보관 항목 수정"
                  : "보관 항목 추가"
                : draft?.id
                  ? "계정 수정"
                  : "계정 등록"}
            </DialogTitle>
            <DialogDescription>
              {selected.name} ·{" "}
              {orgName(draft?.id ? accounts.find((a) => a.id === draft.id)?.org : org)}
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="workspace-form"
              onSubmit={(event) => {
                event.preventDefault();
                const payload = {
                  ...draft,
                  org: draft.id ? accounts.find((a) => a.id === draft.id)?.org : org,
                  secret: draft.secret || null,
                };
                void action(async () => {
                  const version = generation.current;
                  await call("save_vault_account", { input: payload });
                  const items = await call<Account[]>("vault_accounts", {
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
                  서비스
                  <Select
                    label="등록할 서비스"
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
                        kind:
                          mode === "secrets"
                            ? id === "saved-password"
                              ? "password"
                              : "api-key"
                            : connector && ["cli", "subscription"].includes(connector.adapter)
                              ? connector.adapter
                              : "browser",
                      });
                    }}
                  />
                </div>
              )}
              <label>
                계정 이름
                <Input
                  required
                  value={draft.label}
                  placeholder="예: 회사 업무용"
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                />
              </label>
              <div className="vault-field">
                연결 방식
                <Select
                  label="계정 연결 방식"
                  value={draft.kind}
                  disabled={!!draft.id}
                  options={kinds.filter(
                    (k) =>
                      (k.value !== "oauth" || draft.kind === "oauth") &&
                      ["api-key", "password"].includes(k.value) === (mode === "secrets"),
                  )}
                  onValueChange={(kind) => setDraft({ ...draft, kind, secret: "" })}
                />
              </div>
              <label>
                {service === "sentry"
                  ? "Sentry 조직/프로젝트 (선택)"
                  : service === "clarity"
                    ? "Clarity 프로젝트 ID (계정 구분용)"
                    : service === "oci"
                      ? "OCI 프로필"
                      : service === "github"
                        ? "GitHub 사용자@호스트"
                        : "이메일 또는 계정 ID"}
                <Input
                  value={draft.identity}
                  placeholder={service === "github" ? "username@github.com" : "계정 구분 정보"}
                  onChange={(e) => setDraft({ ...draft, identity: e.target.value })}
                />
              </label>
              <label>
                {service === "sentry"
                  ? "Sentry 조직/프로젝트 (선택)"
                  : service === "clarity"
                    ? "Clarity 프로젝트 ID (계정 구분용)"
                    : service === "oci"
                      ? "테넌시 또는 컴파트먼트 OCID"
                      : service === "gcp"
                        ? "프로젝트 ID (선택)"
                        : service === "github"
                          ? "저장소 소유자 / 조직 (선택)"
                          : "팀 또는 프로젝트 범위 (선택)"}
                <Input
                  value={draft.scope}
                  onChange={(e) => setDraft({ ...draft, scope: e.target.value })}
                />
              </label>
              {["api-key", "password"].includes(draft.kind) && (
                <label>
                  {draft.kind === "password" ? "비밀번호" : "API 키"}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={draft.secret}
                    placeholder={draft.id ? "변경할 때만 새 키 입력" : "티투이 암호화 금고에 저장"}
                    onChange={(e) => setDraft({ ...draft, secret: e.target.value })}
                  />
                </label>
              )}
              {draft.kind === "browser" && (
                <p className="vault-note">
                  브라우저 계정은 구분 정보를 보관합니다. 비밀번호나 브라우저 쿠키를 복사하지
                  않습니다.
                </p>
              )}
              {error && (
                <p role="alert" className="workspace-error">
                  {error}
                </p>
              )}
              <Button type="submit" disabled={busy || !draft.label.trim()}>
                {busy ? "저장 중…" : "저장"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
