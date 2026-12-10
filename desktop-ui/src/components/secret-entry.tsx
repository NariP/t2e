import { attempt } from "@/lib/attempt";
import { ALL, ORGS, PERSONAL, currentOrg, isShared, tagLabel } from "@/lib/orgs";
import { GoogleConnect } from "./google-connect";
import { Input } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import "@/vault.css";
import type { Connector } from "@/lib/connector-spec";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { Check, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EnvImport } from "./env-import";
import { Button } from "./ui/button";
import { Select } from "./ui/select";

export function SecretEntry({ org: contextOrg, active }: { org: string; active: boolean }) {
  const [tag, setTag] = useState<string>(() =>
    currentOrg !== ALL ? currentOrg : (ORGS[0]?.id ?? PERSONAL),
  );
  const org = contextOrg === "all" ? tag : contextOrg;
  const [catalog, setCatalog] = useState<Connector[]>([]);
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
      void call<Connector[]>("connector_catalog")
        .then((rows) => {
          if (version !== counter.current) return;
          const options = rows.filter(
            (c) =>
              (!c.org || c.org === org || isShared(c.org)) &&
              (c.adapter === "api-key" || Boolean(c.api) || c.id === "figma"),
          );
          setCatalog(options);
          setService(options.find((c) => c.id === "minimax")?.id || options[0]?.id || "");
        })
        .catch(() => {
          if (version === counter.current) setError("서비스 목록을 불러오지 못했어요.");
        });
    return () => {
      counter.current++;
    };
  }, [org]);
  const allowed = nativeWorkspace && !remoteWorkspace && org !== "all";
  return (
    <section className="secret-entry">
      <header>
        <div className="secret-entry-icon">
          <LockKeyhole size={20} />
        </div>
        <div>
          <h3>
            키 등록 <span className="vault-org-badge">{org === ALL ? "전체" : tagLabel(org)}</span>
          </h3>
          <p>
            키는 이 Mac의 티투이 암호화 금고에 저장해요.
            <br />
            대화나 에이전트에는 전달하지 않아요.
          </p>
        </div>
      </header>
      {contextOrg === "all" && (
        <Select
          label="키 계정 태그"
          value={tag}
          onValueChange={setTag}
          disabled={busy}
          options={ORGS.map((o) => ({ value: o.id, label: tagLabel(o.id) }))}
        />
      )}
      <Tabs defaultValue="manual" className="secret-entry-tabs" onValueChange={() => setSecret("")}>
        <TabsList className="app-tabbar" aria-label="키 등록 방식">
          <TabsTrigger value="manual">직접 입력</TabsTrigger>
          <TabsTrigger value="file">파일에서 가져오기</TabsTrigger>
        </TabsList>
        <TabsContent value="manual">
          {!allowed ? (
            <p>Mac 앱에서 저장할 계정 태그을 선택해 주세요.</p>
          ) : saved ? (
            <output data-block="div" className="secret-saved">
              <Check size={18} /> 금고에 저장했어요.
              <Button
                variant="outline"
                onClick={() => {
                  setSaved(false);
                  setLabel("");
                }}
              >
                다른 키 추가
              </Button>
            </output>
          ) : (
            <form
              autoComplete="off"
              onSubmit={async (e) => {
                e.preventDefault();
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
                        label:
                          label.trim() || catalog.find((c) => c.id === service)?.name || service,
                        identity: "",
                        scope: ["sentry", "clarity"].includes(service) ? scope.trim() : "",
                        kind: "api-key",
                        secret,
                        id: null,
                      },
                    });
                    if (version === generation.current) {
                      setSecret("");
                      setSaved(true);
                      signals.vaultChange.send();
                    }
                  },
                  () => {
                    if (version === generation.current)
                      setError("저장하지 못했어요. 금고 잠금 상태와 서비스 선택을 확인해 주세요.");
                  },
                  () => {
                    if (version === generation.current) setBusy(false);
                  },
                );
              }}
            >
              <div className="vault-field">
                서비스
                <Select
                  label="키 서비스"
                  value={service}
                  disabled={busy}
                  options={catalog.map((c) => ({ value: c.id, label: c.name }))}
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
                    계정 이름
                    <Input
                      value={label}
                      maxLength={160}
                      disabled={busy}
                      onChange={(e) => setLabel(e.target.value)}
                      placeholder="예: 개인용 MiniMax"
                    />
                  </label>
                  {["sentry", "clarity"].includes(service) && (
                    <>
                      <label>
                        {service === "sentry"
                          ? "Sentry 조직/프로젝트 (선택)"
                          : "Clarity 프로젝트 ID (계정 구분용)"}
                        <Input
                          value={scope}
                          disabled={busy}
                          onChange={(e) => setScope(e.target.value)}
                          placeholder={
                            service === "sentry" ? "organization/project-slug" : "프로젝트 ID"
                          }
                        />
                      </label>
                      <p className="muted">
                        {service === "sentry"
                          ? "오류 조회용 토큰을 입력하세요. DSN은 수집 주소라 조회에 사용할 수 없어요. 범위를 비우면 프로젝트 목록을 조회해요."
                          : "프로젝트 설정 → 데이터 내보내기의 API 토큰을 입력하세요. 최근 24시간 지표를 조회하며, 3시간 이내 조회는 저장된 결과를 사용해요."}
                      </p>
                    </>
                  )}
                  <label>
                    API 키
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
                      placeholder="여기에 붙여넣으세요"
                    />
                  </label>
                  <div className="vault-form-actions">
                    <Button type="submit" disabled={busy || !service || !secret.trim()}>
                      {busy ? "저장 중…" : "금고에 저장"}
                    </Button>
                  </div>
                  {error && <p role="alert">{error}</p>}
                </>
              )}
            </form>
          )}
        </TabsContent>
        <TabsContent value="file">
          <EnvImport org={org} onImported={() => signals.vaultChange.send()} />
        </TabsContent>
      </Tabs>
    </section>
  );
}
