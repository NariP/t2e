import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { ALL, ORGS, PERSONAL, currentOrg, isShared, tagLabel } from "@/lib/orgs";
import { currentText } from "@/lib/translation";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { GoogleConnect } from "./google-connect";
import { Input } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import "@/vault.css";
import type { Connector } from "@/lib/connector-spec";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { Check, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EnvImport } from "./env-import";
import { Button } from "./ui/button";
import { Select } from "./ui/select";

function availableForManualEntry(connector: Connector, org: string) {
  const matchesOrg = !connector.org || connector.org === org || isShared(connector.org);
  const acceptsKey =
    connector.adapter === "api-key" || Boolean(connector.api) || connector.id === "figma";
  return matchesOrg && acceptsKey;
}

function SavedSecret({ onAddAnother }: { onAddAnother: () => void }) {
  const t = useText();
  return (
    <output data-block="div" className="secret-saved">
      <Check size={18} /> {t("Saved in the vault.", "금고에 저장했어요.")}
      <Button variant="outline" onClick={onAddAnother}>
        {t("Add another key", "다른 키 추가")}
      </Button>
    </output>
  );
}
export function SecretEntry({ org: contextOrg, active }: { org: string; active: boolean }) {
  const t = useText();
  const [tag, setTag] = useState<string>(() =>
    currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? PERSONAL),
  );
  const org = contextOrg === "all" ? tag : contextOrg;
  const [catalog, setCatalog] = useState<Connector[]>([]);
  const displayed = useConnectorCatalog(catalog);
  const [service, setService] = useState("");
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const generation = useRef(0);
  const [shownOrg, setShownOrg] = useState(org);
  const [wasActive, setWasActive] = useState(active);
  if (shownOrg !== org) {
    setShownOrg(org);
    setSecret("");
    setSaved(false);
    setError("");
    setBusy(false);
  }
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) setSecret("");
  }
  useEffect(() => {
    const counter = generation;
    const version = ++counter.current;
    if (nativeWorkspace && !remoteWorkspace)
      void call("connector_catalog")
        .then((rows) => {
          if (version !== counter.current) return;
          const options = rows.filter((connector) => availableForManualEntry(connector, org));
          setCatalog(options);
          setService(options.find((c) => c.id === "minimax")?.id || options[0]?.id || "");
        })
        .catch(() => {
          const text = currentText();
          if (version === counter.current)
            setError(text("Could not load the service list.", "서비스 목록을 불러오지 못했어요."));
        });
    return () => {
      counter.current++;
    };
  }, [org]);
  const allowed = nativeWorkspace && !remoteWorkspace && org !== "all";
  const hasScope = ["sentry", "clarity"].includes(service);
  const canSave = !busy && !!service && !!secret.trim();
  async function saveSecret() {
    if (busy || service === "gmail") return;
    const version = generation.current;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await call("save_vault_account", {
          input: {
            org,
            service,
            label: label.trim() || catalog.find((c) => c.id === service)?.name || service,
            identity: "",
            scope: hasScope ? scope.trim() : "",
            kind: "api-key",
            secret,
            id: null,
          },
        });
        if (version === generation.current) {
          setSecret("");
          setSaved(true);
        }
      },
      () => {
        if (version === generation.current)
          setError(
            t(
              "Could not save. Check whether the vault is locked and which service is chosen.",
              "저장하지 못했어요. 금고 잠금 상태와 서비스 선택을 확인해 주세요.",
            ),
          );
      },
      () => {
        if (version === generation.current) setBusy(false);
      },
    );
  }

  function renderManualEntry() {
    if (!allowed)
      return (
        <p>
          {t(
            "Choose the account tag to save to in the Mac app.",
            "Mac 앱에서 저장할 계정 태그을 선택해 주세요.",
          )}
        </p>
      );
    if (saved)
      return (
        <SavedSecret
          onAddAnother={() => {
            setSaved(false);
            setLabel("");
          }}
        />
      );
    return (
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void saveSecret();
        }}
      >
        <div className="vault-field">
          {t("Service", "서비스")}
          <Select
            label={t("Key service", "키 서비스")}
            value={service}
            disabled={busy}
            options={displayed.map((c) => ({ value: c.id, label: c.name }))}
            onValueChange={(v) => {
              setService(v);
              setSecret("");
              setScope("");
            }}
          />
        </div>
        {["gmail", "google-calendar"].includes(service) ? (
          <GoogleConnect org={org} service={service as "gmail" | "google-calendar"} />
        ) : (
          <>
            <label>
              {t("Account name", "계정 이름")}
              <Input
                value={label}
                maxLength={160}
                disabled={busy}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("e.g. Personal MiniMax", "예: 개인용 MiniMax")}
              />
            </label>
            {hasScope && (
              <>
                <label>
                  {service === "sentry"
                    ? t("Sentry organization/project (optional)", "Sentry 조직/프로젝트 (선택)")
                    : t(
                        "Clarity project ID (to distinguish accounts)",
                        "Clarity 프로젝트 ID (계정 구분용)",
                      )}
                  <Input
                    value={scope}
                    disabled={busy}
                    onChange={(e) => setScope(e.target.value)}
                    placeholder={
                      service === "sentry"
                        ? "organization/project-slug"
                        : t("Project ID", "프로젝트 ID")
                    }
                  />
                </label>
                <p className="muted">
                  {service === "sentry"
                    ? t(
                        "Enter a token for reading errors. A DSN is a collection address and cannot read errors. Leave the scope blank to list projects.",
                        "오류 조회용 토큰을 입력하세요. DSN은 수집 주소라 조회에 사용할 수 없어요. 범위를 비우면 프로젝트 목록을 조회해요.",
                      )
                    : t(
                        "Enter the API token from Project settings → Data export. Metrics cover the last 24 hours. Requests within three hours use saved results.",
                        "프로젝트 설정 → 데이터 내보내기의 API 토큰을 입력하세요. 최근 24시간 지표를 조회하며, 3시간 이내 조회는 저장된 결과를 사용해요.",
                      )}
                </p>
              </>
            )}
            <label>
              {t("API key", "API 키")}
              <Input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                autoCapitalize="none"
                value={secret}
                disabled={busy}
                maxLength={16384}
                onChange={(e) => setSecret(e.target.value)}
                required
                placeholder={t("Paste it here", "여기에 붙여넣으세요")}
              />
            </label>
            <div className="vault-form-actions">
              <Button type="submit" disabled={!canSave}>
                {busy ? t("Saving…", "저장 중…") : t("Save in vault", "금고에 저장")}
              </Button>
            </div>
            <ErrorLine>{error}</ErrorLine>
          </>
        )}
      </form>
    );
  }
  return (
    <section className="secret-entry">
      <header>
        <div className="secret-entry-icon">
          <LockKeyhole size={20} />
        </div>
        <div>
          <h3>
            {t("Add a key", "키 등록")}{" "}
            <span className="vault-org-badge">
              {org === ALL ? t("All", "전체") : tagLabel(org)}
            </span>
          </h3>
          <p>
            {t(
              "Keys are saved in the T2E encrypted vault on this Mac.",
              "키는 이 Mac의 티투이 암호화 금고에 저장해요.",
            )}
            <br />
            {t("They are never passed to chats or agents.", "대화나 에이전트에는 전달하지 않아요.")}
          </p>
        </div>
      </header>
      {contextOrg === "all" && (
        <Select
          label={t("Key account tag", "키 계정 태그")}
          value={tag}
          onValueChange={setTag}
          disabled={busy}
          options={ORGS.map((o) => ({ value: o.id, label: tagLabel(o.id) }))}
        />
      )}
      <Tabs defaultValue="manual" className="secret-entry-tabs" onValueChange={() => setSecret("")}>
        <TabsList className="app-tabbar" aria-label={t("How to add a key", "키 등록 방식")}>
          <TabsTrigger value="manual">{t("Enter manually", "직접 입력")}</TabsTrigger>
          <TabsTrigger value="file">{t("Import from file", "파일에서 가져오기")}</TabsTrigger>
        </TabsList>
        <TabsContent value="manual">{renderManualEntry()}</TabsContent>
        <TabsContent value="file">
          <EnvImport org={org} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
