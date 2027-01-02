import { ErrorLine } from "@/components/ui/error-line";
import type { Artifact } from "@/features/artifacts/author";
import { library } from "@/features/artifacts/client";
import { ConnectorKeySettings } from "@/features/organizations/ConnectorKeySettings";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { connectorSource } from "@/lib/connector-actions";
import { type Connector, connectorVisible } from "@/lib/connector-spec";
import { builtinConnectors } from "@/lib/connector-text";
import { errorMessage } from "@/lib/error-text";
import { ORGS } from "@/lib/orgs";
import { visibleIn } from "@/lib/orgs";
import { readRecords } from "@/lib/records";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ConnectorImport, exportConnectors } from "./connector-import";
import { TelegramConnect } from "./telegram-connect";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
function matchesAdapter(adapter: Connector["adapter"], type: string) {
  switch (type) {
    case "all":
      return true;
    case "api":
      return ["api-key", "password"].includes(adapter);
    case "agent":
      return ["cli", "subscription"].includes(adapter);
    default:
      return adapter === type;
  }
}

function getConnectionLabel(t: Text, item: Connector) {
  const apiLabels: Partial<Record<NonNullable<Connector["api"]>["kind"], string>> = {
    audio: t("Music", "음악"),
    comfyui: t("Workflow", "워크플로"),
  };

  if (item.api?.resources) return t("API and CLI lookup", "API·CLI 조회");
  if (item.api)
    return t("{type} execution connection", "{type} 실행 연결", {
      type: apiLabels[item.api.kind] ?? "API",
    });
  if (item.adapter === "browser") return t("Browser connection", "브라우저 연결");
  return item.capabilities.join(" · ");
}

function getOrgPrefix(org: Connector["org"]) {
  if (!org || !ORGS.some((o) => o.id === org && !o.personal)) return "";
  return `${org.charAt(0).toUpperCase()}${org.slice(1)} · `;
}

export function ConnectorPanel({
  org,
  onOpenBrowser,
  onAccounts,
}: {
  org: string;
  onOpenBrowser: (url: string) => void;
  onAccounts: (service?: string, secret?: boolean) => void;
}) {
  const t = useText();
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [items, setItems] = useState<Connector[]>(builtinConnectors);
  const displayed = useConnectorCatalog(items);
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const { busy, error, run: execute, setError } = useAction("");
  useEffect(() => {
    let live = true;
    if (nativeWorkspace)
      void call("connector_catalog")
        .then((v) => {
          if (live) setItems(v);
        })
        .catch((e) => {
          if (live)
            setError(
              errorMessage(
                e,
                t("The connector list couldn't be loaded.", "커넥터 목록을 불러오지 못했어요."),
              ),
            );
        });
    return () => {
      live = false;
    };
  }, [setError, t]);
  const [previous, setPrevious] = useState<
    { id: string; org: string; label: string; service: string }[]
  >([]);
  useEffect(() => {
    if (!nativeWorkspace) return;
    void readRecords<typeof previous>("providers", [])
      .then(setPrevious)
      .catch((e) =>
        setError(
          errorMessage(
            e,
            t("Existing connections couldn't be loaded.", "기존 연결을 불러오지 못했어요."),
          ),
        ),
      );
  }, [setError, t]);
  const [made, setMade] = useState<Artifact[]>([]);
  const loadMade = useCallback(async () => {
    if (!nativeWorkspace) return;
    await attempt(
      async () => {
        const owners = org === "all" ? ORGS.map((o) => o.id) : [org];
        const lists = await Promise.all(
          owners.map((organization) => library.list({ org: organization })),
        );
        const seen = new Set<string>();
        setMade(
          lists.flat().filter((item) => {
            const manifest = item.bundle.manifest;
            if (
              manifest.kind !== "connector" ||
              (manifest.provider && manifest.provider !== "generation") ||
              seen.has(item.id)
            )
              return false;
            seen.add(item.id);
            return true;
          }),
        );
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("The connector list couldn't be loaded.", "커넥터 목록을 불러오지 못했어요."),
          ),
        );
      },
    );
  }, [org, setError, t]);
  useEffect(() => {
    void loadMade();
  }, [loadMade]);
  signals.connectorsChange.useOn(() => void loadMade());
  const query = search.toLowerCase();
  const shownMade = made.filter(
    (item) =>
      ["all", "api"].includes(type) && item.bundle.manifest.name.toLowerCase().includes(query),
  );
  const legacy = previous.filter(
    (row) =>
      row.service === "comfyui" &&
      visibleIn(row.org, org) &&
      ["all", "api"].includes(type) &&
      row.label.toLowerCase().includes(query),
  );
  function matchesFilters(c: Connector) {
    return (
      matchesAdapter(c.adapter, type) &&
      connectorVisible(c, org) &&
      `${c.name} ${c.org || ""}`.toLowerCase().includes(query)
    );
  }
  const visible = displayed.filter(matchesFilters);
  const canConfigureTelegram = nativeWorkspace && org !== "all";
  return (
    <section className="tool-pane">
      <div className="tool-controls">
        <Button variant="outline" disabled={!nativeWorkspace} onClick={() => setAdding(true)}>
          <Plus size={15} />
          {t("Add", "추가")}
        </Button>
        <Button variant="ghost" onClick={() => onAccounts()}>
          {t("Accounts & vault", "계정·금고")}
        </Button>
        {nativeWorkspace && (
          <ConnectorImport onImported={(v) => setItems((old) => [...old, ...v])} />
        )}
        <Button variant="ghost" onClick={() => exportConnectors(items)}>
          {t("Export definitions", "정의 내보내기")}
        </Button>
      </div>
      <div className="tool-controls connector-filters">
        <label className="connector-search">
          <Search size={16} />
          <Input
            aria-label={t("Search connectors", "커넥터 검색")}
            placeholder={t("Search services", "서비스 검색")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <Select
          label={t("Connector connection method", "커넥터 연결 방식")}
          value={type}
          onValueChange={setType}
          options={[
            { value: "all", label: t("All connections", "모든 연결") },
            { value: "browser", label: t("Browser", "브라우저") },
            { value: "api", label: t("API and password", "API·비밀번호") },
            { value: "agent", label: t("CLI and subscription", "CLI·구독") },
            { value: "local", label: t("Mac app", "Mac 앱") },
          ]}
        />
      </div>
      <ErrorLine>{error}</ErrorLine>
      <div className="connector-rows">
        {visible.map((item) => (
          <article key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <small>
                {getOrgPrefix(item.org)}
                {getConnectionLabel(t, item)}
              </small>
            </div>
            {item.adapter === "browser" ? (
              <Button
                variant="ghost"
                disabled={org === "all"}
                onClick={() => onOpenBrowser(item.url)}
                size="icon-xs"
                aria-label={t("Open {name}", "{name} 열기", { name: item.name })}
              >
                <ArrowUpRight />
              </Button>
            ) : (
              <Button
                variant="ghost"
                disabled={item.id === "telegram" && !canConfigureTelegram}
                onClick={() =>
                  item.id === "telegram"
                    ? setTelegramOpen(true)
                    : onAccounts(item.id, ["api-key", "password"].includes(item.adapter))
                }
              >
                {t("Settings", "설정")}
              </Button>
            )}
          </article>
        ))}
        {legacy.map((row) => (
          <article key={row.id}>
            <div>
              <strong>{row.label}</strong>
              <small>
                {t("Existing generation connection · {org}", "기존 생성 연결 · {org}", {
                  org: row.org,
                })}
              </small>
            </div>
          </article>
        ))}
        {shownMade.map((item) => (
          <article key={item.id}>
            <div>
              <strong>{item.bundle.manifest.name}</strong>
              <small>{connectorSource(item.origin)}</small>
              {item.bundle.manifest.provider === "generation" &&
                item.bundle.manifest.requiresAuth &&
                item.bundle.manifest.baseUrl && (
                  <details>
                    <summary>{t("Generation service settings", "생성 서비스 설정")}</summary>
                    {org === "all" ? (
                      <p>
                        {t(
                          "Choose an organization to connect a key.",
                          "키를 연결할 조직을 선택하세요.",
                        )}
                      </p>
                    ) : (
                      <ConnectorKeySettings
                        key={org}
                        connectorId={item.id}
                        org={org}
                        origin={item.bundle.manifest.baseUrl}
                      />
                    )}
                  </details>
                )}
            </div>
          </article>
        ))}
      </div>
      {!visible.length && !shownMade.length && !legacy.length && (
        <p className="utility-empty">{t("No results.", "검색 결과가 없어요.")}</p>
      )}
      {org === "all" && (
        <p className="muted">
          {t(
            "Choose an account tag here to open the browser.",
            "브라우저를 열려면 이 화면에서 계정 태그를 선택하세요.",
          )}
        </p>
      )}
      <small>
        {t(
          "A browser connection opens the web tool. Sign-ins are kept per space, separately from automatic API calls.",
          "브라우저 연결은 해당 웹 도구를 엽니다. 로그인은 공간별로 보관되며, API 자동 실행과는 별도입니다.",
        )}
      </small>
      <Dialog open={telegramOpen} onOpenChange={setTelegramOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Connect Telegram", "Telegram 연결")}</DialogTitle>
            <DialogDescription>
              {t(
                "T2E checks recent alerts from the chosen chat.",
                "선택한 대화의 최근 알림을 티투이가 조회해요.",
              )}
            </DialogDescription>
          </DialogHeader>
          {telegramOpen && <TelegramConnect key={org} org={org} />}
        </DialogContent>
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Add connector", "커넥터 추가")}</DialogTitle>
            <DialogDescription>
              {t(
                "Register a web tool here. Automatic API calls require a separate connection.",
                "웹 도구를 등록합니다. API 자동 실행은 별도 연결이 필요합니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          <form
            className="workspace-form"
            onSubmit={async (e) => {
              e.preventDefault();
              await execute(
                async () => {
                  const item = await call("add_connector", { name, url });
                  setItems((old) => [...old, item]);
                  setAdding(false);
                  setName("");
                  setUrl("");
                },
                (e) =>
                  errorMessage(
                    e,
                    t(
                      "The connector settings couldn't be changed.",
                      "커넥터 설정을 바꾸지 못했어요.",
                    ),
                  ),
              );
            }}
          >
            <Input
              aria-label={t("Service name", "서비스 이름")}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              aria-label={t("Web address", "웹 주소")}
              required
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <ErrorLine>{error}</ErrorLine>
            <Button disabled={busy}>{t("Save", "저장")}</Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
