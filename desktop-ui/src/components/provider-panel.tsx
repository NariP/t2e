import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attemptSync } from "@/lib/attempt";
import { type Connector, connectorVisible } from "@/lib/connector-spec";
import { builtinConnectors } from "@/lib/connector-text";
import { errorMessage } from "@/lib/error-text";
import { isShared, visibleIn } from "@/lib/orgs";
import type { ProviderProfile as Provider } from "@/lib/provider-profile";
import { preferredProviderId } from "@/lib/provider-selection";
import { readRecords } from "@/lib/records";
import { useAction } from "@/lib/use-action";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
type Account = {
  id: string;
  org: string;
  label: string;
  service: string;
  kind: string;
  hasSecret: boolean;
  archived: boolean;
  identity: string;
  scope: string;
};
const isVisible = (scope: string, org: string) => visibleIn(org, scope);
const kinds = (t: Text): Record<string, string> => ({
  video: t("Video", "영상"),
  audio: t("Music", "음악"),
  image: t("Image", "이미지"),
  text: t("Text", "텍스트"),
  decision: t("Decision", "판단"),
});
export function ProviderPanel({ org, onVault }: { org: string; onVault: () => void }) {
  const t = useText();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rawCatalog, setCatalog] = useState<Connector[]>(builtinConnectors);
  const catalog = useConnectorCatalog(rawCatalog);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<Provider | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  const [seenOrg, setSeenOrg] = useState(org);
  if (seenOrg !== org) {
    setSeenOrg(org);
    setAccounts([]);
    setSelected("");
    setDraft(null);
    setError("");
  }
  useEffect(() => {
    let live = true;
    void Promise.all([
      readRecords<Provider[]>("providers", []),
      nativeWorkspace ? call("vault_accounts", { org }) : Promise.resolve([]),
      nativeWorkspace ? call("connector_catalog") : Promise.resolve(builtinConnectors),
    ])
      .then(([p, a, c]) => {
        if (live) {
          setProviders(p);
          setAccounts(
            a.filter((x) => !x.archived && x.hasSecret && ["api-key", "password"].includes(x.kind)),
          );
          setCatalog(c);
          setSelected(
            preferredProviderId(
              p.filter((x) => isVisible(org, x.org) && x.service !== "comfyui"),
              org,
            ),
          );
        }
      })
      .catch((e) => {
        if (live)
          setError(
            errorMessage(e, {
              en: "Could not load AI connections.",
              ko: "AI 연결 정보를 불러오지 못했어요.",
            }),
          );
      });
    return () => {
      live = false;
    };
  }, [setError, org]);
  const services = catalog.filter(
    (c) =>
      c.api?.kind !== "comfyui" &&
      (c.api?.submit || c.api?.kind === "decision") &&
      connectorVisible(c, org),
  );
  const visible = providers
    .filter((p) => isVisible(org, p.org) && p.service !== "comfyui")
    .sort((a, b) => Number(a.org !== org) - Number(b.org !== org));
  const provider = visible.find((p) => p.id === selected);
  const api = catalog.find((c) => c.id === provider?.service)?.api;
  const draftApi = catalog.find((c) => c.id === draft?.service)?.api;
  const matches = (a: Account, c: Connector | undefined) => {
    if (c?.api?.auth.type === "basic") {
      const api = c.api;
      return attemptSync(
        () =>
          a.kind === "password" &&
          a.service === "saved-password" &&
          a.identity === (api.auth as { username?: string }).username &&
          new URL(a.scope).origin === new URL(api.baseUrl).origin,
        () => false,
      );
    }
    return a.kind === "api-key" && a.service === c?.id;
  };
  const eligible = accounts.filter(
    (a) =>
      matches(
        a,
        catalog.find((c) => c.id === draft?.service),
      ) &&
      (a.org === (draft?.org || org) || isShared(a.org)),
  );
  const changeService = (service: string) => {
    const c = services.find((c) => c.id === service);
    if (draft)
      setDraft({
        ...draft,
        service,
        accountId:
          accounts.find((a) => matches(a, c) && (a.org === draft.org || isShared(a.org)))?.id || "",
        model: c?.api?.defaultModel || "",
      });
  };
  async function save() {
    if (!draft) return;
    await execute(
      async () => {
        setProviders(
          await call("provider_save", {
            provider: draft,
            expected: providers.find((p) => p.id === draft.id) || null,
          }),
        );
        setSelected(draft.id);
        setDraft(null);
      },
      (e) =>
        errorMessage(e, {
          en: "Could not change the AI connection settings.",
          ko: "AI 연결 설정을 바꾸지 못했어요.",
        }),
    );
  }
  return (
    <div className="tool-pane">
      <h2>{t("AI connections", "AI 연결")}</h2>
      <p>
        {t(
          "Links a connector's run method to a vault account. The key itself is not saved in this setting.",
          "커넥터의 실행 방식과 금고 계정을 연결합니다. 키 원문은 이 설정에 저장되지 않아요.",
        )}
      </p>
      <div className="tool-controls">
        <Button variant="outline" onClick={onVault}>
          {t("Manage keys", "키 관리")}
        </Button>
        <Button
          disabled={!nativeWorkspace || !services.length || org === "all"}
          onClick={() => {
            const c = services[0];
            if (!c) return;
            setDraft({
              id: crypto.randomUUID(),
              org,
              label: "",
              service: c.id,
              accountId: accounts.find((a) => matches(a, c))?.id || "",
              model: c.api?.defaultModel || "",
            });
          }}
        >
          {t("Add connection", "연결 추가")}
        </Button>
        {provider && (
          <Button variant="ghost" onClick={() => setDraft(provider)}>
            {t("Edit", "수정")}
          </Button>
        )}
      </div>
      <Select
        label={t("AI connection to use", "사용할 AI 연결")}
        value={selected}
        onValueChange={(v) => {
          setSelected(v);
        }}
        options={visible.map((p) => ({ value: p.id, label: `${p.label} · ${p.org}` }))}
      />
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v) setDraft(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("AI connection settings", "AI 연결 설정")}</DialogTitle>
            <DialogDescription>
              {t(
                "Services are defined in connectors and credentials are kept in the vault.",
                "서비스 정의는 커넥터에서, 인증 정보는 금고에서 관리합니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="workspace-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label>
                {t("Connection name", "연결 이름")}
                <Input
                  required
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                />
              </label>
              <Select
                label={t("Service", "서비스")}
                value={draft.service}
                onValueChange={changeService}
                options={services.map((c) => ({
                  value: c.id,
                  label: c.api ? `${c.name} · ${kinds(t)[c.api.kind]}` : c.name,
                }))}
              />
              {draftApi?.auth.type !== "none" && (
                <>
                  <Select
                    label={t("Connected account", "연결 계정")}
                    value={draft.accountId}
                    onValueChange={(id) => setDraft({ ...draft, accountId: id })}
                    options={eligible.map((a) => ({ value: a.id, label: `${a.label} · ${a.org}` }))}
                  />
                  {!eligible.length && (
                    <p>
                      {t(
                        "Add this service's credentials to the vault first.",
                        "먼저 이 서비스의 인증 정보를 금고에 등록하세요.",
                      )}
                    </p>
                  )}
                </>
              )}
              <label>
                {t("Model ID", "모델 ID")}
                <Input
                  aria-label={t("API model ID", "API 모델 ID")}
                  value={draft.model}
                  placeholder={
                    draftApi?.defaultModel ||
                    t("The provider's model or endpoint ID", "공급자의 모델 또는 엔드포인트 ID")
                  }
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
              </label>
              {draftApi?.kind !== "decision" && (
                <details className="generation-inputs">
                  <summary>{t("Generation budget", "생성 예산")}</summary>
                  <Checkbox
                    checked={!!draft.budget}
                    onChange={(on) =>
                      setDraft({ ...draft, budget: on ? { dailyUsd: 0, requestUsd: 0 } : null })
                    }
                  >
                    {t("Limit daily generation by estimated cost", "예상 비용으로 일일 생성 제한")}
                  </Checkbox>
                  {draft.budget && (
                    <>
                      <label>
                        {t("Daily limit (USD)", "일일 한도 (USD)")}
                        <Input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={draft.budget.dailyUsd || ""}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              budget: {
                                requestUsd: draft.budget?.requestUsd ?? 0,
                                dailyUsd: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        {t("Estimated cost per generation (USD)", "생성 1건당 예상 비용 (USD)")}
                        <Input
                          type="number"
                          min="0.001"
                          step="0.001"
                          required
                          value={draft.budget.requestUsd || ""}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              budget: {
                                dailyUsd: draft.budget?.dailyUsd ?? 0,
                                requestUsd: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                      <small>
                        {t(
                          "The estimated cost is reserved when a request is accepted. It is not a real billing limit; check option prices with the provider. Failed or unconfirmed requests keep their reservation to avoid double charges. Days follow the Mac's local date.",
                          "입력한 예상 비용을 접수 시 예약합니다. 실제 청구 한도가 아니며 옵션별 비용은 공급자에서 확인하세요. 실패·접수 불명 요청도 중복 결제를 막기 위해 예약액을 유지해요. Mac 현지 날짜 기준입니다.",
                        )}
                      </small>
                    </>
                  )}
                </details>
              )}
              <small>
                {t("Request server: {url}", "요청 서버: {url}", { url: draftApi?.baseUrl ?? "" })}
              </small>
              <ErrorLine>{error}</ErrorLine>
              <Button
                disabled={
                  busy ||
                  !draft.label.trim() ||
                  (draftApi?.auth.type !== "none" && !draft.accountId)
                }
              >
                {t("Save", "저장")}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {api?.kind === "decision" && (
        <p>
          {t(
            "Used to decide the next step of browser tasks. The key and model are managed in this connection.",
            "브라우저 작업의 다음 동작을 판단할 때 사용해요. 키와 모델은 이 연결에서 관리합니다.",
          )}
        </p>
      )}
      {error && !draft && <ErrorLine>{error}</ErrorLine>}
    </div>
  );
}
