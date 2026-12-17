import type { Artifact } from "@/features/artifacts/author";
import { library } from "@/features/artifacts/client";
import { ConnectorKeySettings } from "@/features/organizations/ConnectorKeySettings";
import { attempt } from "@/lib/attempt";
import { connectorSource } from "@/lib/connector-actions";
import { type Connector, connectorVisible } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { ORGS } from "@/lib/orgs";
import { visibleIn } from "@/lib/orgs";
import { readRecords } from "@/lib/records";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import builtin from "../../connectors/registry.json";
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

const apiLabels: Partial<Record<NonNullable<Connector["api"]>["kind"], string>> = {
  audio: "음악",
  comfyui: "워크플로",
};

function getConnectionLabel(item: Connector) {
  if (item.api?.resources) return "API·CLI 조회";
  if (item.api) return `${apiLabels[item.api.kind] ?? "API"} 실행 연결`;
  if (item.adapter === "browser") return "브라우저 연결";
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
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [items, setItems] = useState<Connector[]>(builtin as Connector[]);
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (nativeWorkspace)
      void call<Connector[]>("connector_catalog")
        .then((v) => {
          if (live) setItems(v);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "커넥터 목록을 불러오지 못했어요."));
        });
    return () => {
      live = false;
    };
  }, []);
  const [previous, setPrevious] = useState<
    { id: string; org: string; label: string; service: string }[]
  >([]);
  useEffect(() => {
    if (!nativeWorkspace) return;
    void readRecords<typeof previous>("providers", [])
      .then(setPrevious)
      .catch((e) => setError(errorMessage(e, "기존 연결을 불러오지 못했어요.")));
  }, []);
  const [made, setMade] = useState<Artifact[]>([]);
  const loadMade = useCallback(async () => {
    if (!nativeWorkspace) return;
    await attempt(
      async () => {
        const owners = org === "all" ? ORGS.map((o) => o.id) : [org];
        const lists = await Promise.all(
          owners.map((organization) => library.list({ organization })),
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
        setError(errorMessage(e, "커넥터 목록을 불러오지 못했어요."));
      },
    );
  }, [org]);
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
  const visible = items.filter(matchesFilters);
  const canConfigureTelegram = nativeWorkspace && org !== "all";
  return (
    <section className="tool-pane">
      <div className="tool-controls">
        <Button variant="outline" disabled={!nativeWorkspace} onClick={() => setAdding(true)}>
          <Plus size={15} />
          추가
        </Button>
        <Button variant="ghost" onClick={() => onAccounts()}>
          계정·금고
        </Button>
        {nativeWorkspace && (
          <ConnectorImport onImported={(v) => setItems((old) => [...old, ...v])} />
        )}
        <Button variant="ghost" onClick={() => exportConnectors(items)}>
          정의 내보내기
        </Button>
      </div>
      <div className="tool-controls connector-filters">
        <label className="connector-search">
          <Search size={16} />
          <Input
            aria-label="커넥터 검색"
            placeholder="서비스 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <Select
          label="커넥터 연결 방식"
          value={type}
          onValueChange={setType}
          options={[
            { value: "all", label: "모든 연결" },
            { value: "browser", label: "브라우저" },
            { value: "api", label: "API·비밀번호" },
            { value: "agent", label: "CLI·구독" },
            { value: "local", label: "Mac 앱" },
          ]}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="connector-rows">
        {visible.map((item) => (
          <article key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <small>
                {getOrgPrefix(item.org)}
                {getConnectionLabel(item)}
              </small>
            </div>
            {item.adapter === "browser" ? (
              <Button
                variant="ghost"
                disabled={org === "all"}
                onClick={() => onOpenBrowser(item.url)}
                size="icon-xs"
                aria-label={`${item.name} 열기`}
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
                설정
              </Button>
            )}
          </article>
        ))}
        {legacy.map((row) => (
          <article key={row.id}>
            <div>
              <strong>{row.label}</strong>
              <small>기존 생성 연결 · {row.org}</small>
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
                    <summary>생성 서비스 설정</summary>
                    {org === "all" ? (
                      <p>키를 연결할 조직을 선택하세요.</p>
                    ) : (
                      <ConnectorKeySettings
                        key={org}
                        connectorId={item.id}
                        organization={org}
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
        <p className="utility-empty">검색 결과가 없어요.</p>
      )}
      {org === "all" && (
        <p className="muted">브라우저를 열려면 이 화면에서 계정 태그를 선택하세요.</p>
      )}
      <small>
        브라우저 연결은 해당 웹 도구를 엽니다. 로그인은 공간별로 보관되며, API 자동 실행과는
        별도입니다.
      </small>
      <Dialog open={telegramOpen} onOpenChange={setTelegramOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Telegram 연결</DialogTitle>
            <DialogDescription>선택한 대화의 최근 알림을 티투이가 조회해요.</DialogDescription>
          </DialogHeader>
          {telegramOpen && <TelegramConnect key={org} org={org} />}
        </DialogContent>
      </Dialog>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>커넥터 추가</DialogTitle>
            <DialogDescription>
              웹 도구를 등록합니다. API 자동 실행은 별도 연결이 필요합니다.
            </DialogDescription>
          </DialogHeader>
          <form
            className="workspace-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              await attempt(
                async () => {
                  const item = await call<Connector>("add_connector", { name, url });
                  setItems((old) => [...old, item]);
                  setAdding(false);
                  setName("");
                  setUrl("");
                },
                (e) => {
                  setError(errorMessage(e, "커넥터 설정을 바꾸지 못했어요."));
                },
                () => {
                  setBusy(false);
                },
              );
            }}
          >
            <Input
              aria-label="서비스 이름"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              aria-label="웹 주소"
              required
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            {error && <p role="alert">{error}</p>}
            <Button disabled={busy}>저장</Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
