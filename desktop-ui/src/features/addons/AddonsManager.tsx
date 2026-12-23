import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { type PanelId, useWorkbench } from "@/components/workbench";
import { ORGS, PERSONAL } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import {
  type Catalog,
  type SourcePreview,
  library,
  recommendedList,
  reviewedPackage,
} from "../artifacts/client";
import { useDirectory } from "../organizations/store";
import { AddonSettingsSection } from "./AddonSettingsSection";
import { addonPanelId, builtinOf, useInstalledAddons } from "./model";

const panelBuiltins: string[] = ["simulator", "deployments", "polish", "usage"];
function openTargets(item: Artifact): { id: PanelId; title: string }[] {
  const m = item.bundle.manifest;
  const builtin = builtinOf(item);
  if (!builtin)
    return (m.panels ?? []).map((p) => ({ id: addonPanelId(item.id, p.id), title: p.title }));
  if (!panelBuiltins.includes(builtin)) return [];
  return [{ id: builtin as PanelId, title: m.panels?.[0]?.title ?? m.name }];
}
const sources: [string, string][] = [
  ["git:", "Git"],
  ["market:", "추천 목록"],
  ["local:", "로컬 폴더"],
];
const sourceName = (origin: string) => {
  const match = sources.find(([prefix]) => origin.startsWith(prefix));
  return match ? `${match[1]} · ${origin.slice(match[0].length)}` : origin;
};

function Preview({
  preview,
  busy,
  onInstall,
  onCancel,
}: {
  preview: SourcePreview;
  busy: boolean;
  onInstall: (targetOrg: string) => void;
  onCancel: () => void;
}) {
  const m = preview.bundle.manifest;
  const { directory } = useDirectory();
  const [selected, setSelected] = useState("");
  const organizations = directory?.organizations ?? ORGS;
  const targetOrg = selected || directory?.current || PERSONAL;
  const validTarget = organizations.some((org) => org.id === targetOrg);
  const actions = (m.scripts ?? []).map((entry) => {
    const doc = preview.bundle.files[entry];
    const steps = doc?.type === "steps" ? doc.steps.join(" → ") : entry;
    const calls = doc?.type === "steps" ? (doc.calls ?? []) : [];
    return `${steps}${calls.length ? ` · 커넥터 동작 ${calls.map((c) => c.action).join(", ")}` : ""}`;
  });
  for (const action of m.actions ?? []) actions.push(action.title);
  return (
    <section
      className="addon-preview flex flex-col items-start gap-3 rounded-lg border border-border p-4"
      aria-label="설치 전 확인"
    >
      <h4 className="text-sm font-semibold">
        {m.name} {m.version}
      </h4>
      <dl className="grid w-full gap-1.5 text-[13px] [&_dt]:w-12 [&_dt]:shrink-0 [&_dt]:text-muted-foreground">
        <div>
          <dt>출처</dt>
          <dd>{sourceName(preview.origin)}</dd>
        </div>
        <div>
          <dt>버전</dt>
          <dd>{preview.commit ? `${m.version} · 커밋 ${preview.commit}` : m.version}</dd>
        </div>
        <div>
          <dt>화면</dt>
          <dd>{(m.panels ?? []).map((p) => p.title).join(", ") || "없음"}</dd>
        </div>
        <div>
          <dt>헤더</dt>
          <dd>
            {(m.headers ?? [])
              .map((h) => `${h.title} (${h.placement === "menu" ? "메뉴" : "버튼"})`)
              .join(", ") || "없음"}
          </dd>
        </div>
        <div>
          <dt>동작</dt>
          <dd>{actions.join(" / ") || "없음"}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {m.kind !== "addon" && (
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            설치할 조직
            <Select
              label="설치할 조직"
              value={targetOrg}
              disabled={busy}
              options={organizations.map(({ id, name }) => ({ value: id, label: name }))}
              onValueChange={setSelected}
            />
          </label>
        )}
        <Button
          disabled={busy || (m.kind !== "addon" && !validTarget)}
          onClick={() => onInstall(targetOrg)}
        >
          설치
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          취소
        </Button>
      </div>
    </section>
  );
}

export function AddonsManager() {
  const { items } = useInstalledAddons();
  const { open } = useWorkbench();
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<SourcePreview | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const { busy, error, run: execute } = useAction("");
  const [done, setDone] = useState("");
  const run = (task: () => Promise<void>) => {
    setDone("");
    void execute(task, (e) => (e instanceof Error ? e.message : String(e)));
  };
  const loadCatalog = () =>
    run(async () => {
      setCatalog(await recommendedList());
    });
  useEffect(loadCatalog, []);
  return (
    <div className="flex flex-col gap-9">
      <section className="settings-section" aria-label="설치한 애드온">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>설치한 애드온</h3>
            <p className="settings-hint">현재 프로필에 설치된 확장 화면과 동작 모듈입니다.</p>
          </div>
        </div>
        <div className="settings-card overflow-hidden">
          {items.length === 0 ? (
            <div className="settings-row">
              <p className="settings-hint">설치한 애드온이 없어요.</p>
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-border empty:hidden">
              {items.map((item) => {
                const m = item.bundle.manifest;
                const targets = openTargets(item);
                return (
                  <li key={item.id} className="settings-row">
                    <div className="settings-label">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{m.name}</span>
                        <span className="settings-pill is-brand">{m.version}</span>
                      </span>
                      <small className="min-w-0 truncate">{sourceName(item.origin ?? "")}</small>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {targets.map((panel) => (
                        <Button
                          key={panel.id}
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${panel.title} 열기`}
                          title={`${panel.title} 열기`}
                          onClick={() => open(panel.id)}
                        >
                          <ExternalLink />
                        </Button>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
      <AddonSettingsSection />
      <section className="settings-section" aria-label="추천 애드온 및 커넥터">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>추천 목록 및 직접 설치</h3>
            <p className="settings-hint">
              검토된 패키지를 확인하고 설치하거나 Git 주소·로컬 폴더에서 직접 불러옵니다.
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label="추천 목록 새로고침"
            title="추천 목록 새로고침"
            onClick={loadCatalog}
          >
            <RefreshCw />
          </Button>
        </div>
        <div className="settings-card overflow-hidden">
          {catalog && catalog.packages.length === 0 && (
            <div className="settings-row">
              <p className="settings-hint">아직 등재된 애드온이나 커넥터가 없어요.</p>
            </div>
          )}
          {(catalog?.packages.length ?? 0) > 0 && (
            <ul className="flex w-full flex-col divide-y divide-border">
              {catalog?.packages.map((p) => (
                <li key={p.packageId} className="settings-row">
                  <div className="settings-label">
                    <span>
                      {p.name}
                      <span className="sr-only"> · </span>
                    </span>
                    <small>
                      {p.repository}
                      {p.path && `/${p.path}`} · {p.commit.slice(0, 12)}
                    </small>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={`${p.name} 확인`}
                    onClick={() =>
                      run(async () => {
                        setPreview(await reviewedPackage(p.packageId));
                      })
                    }
                  >
                    설치 확인
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <section className="settings-row" aria-label="직접 설치">
            <div className="settings-label">
              <span>Git 주소 · 로컬 폴더로 직접 설치</span>
              <small>사전 권한 검토 카드에서 변경 범위를 확인한 뒤 설치합니다.</small>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <label className="w-52">
                <span className="sr-only">Git 주소</span>
                <Input
                  value={url}
                  placeholder="https://github.com/..."
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <Button
                size="sm"
                disabled={busy || !url.trim()}
                aria-label="저장소 확인"
                onClick={() =>
                  run(async () => {
                    setPreview(await library.git(url.trim()));
                  })
                }
              >
                저장소 확인
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const picked = await library.local();
                    if (picked) setPreview(picked);
                  })
                }
              >
                폴더 열기
              </Button>
            </div>
          </section>
        </div>
      </section>
      {preview && (
        <Preview
          key={preview.bundle.manifest.packageId}
          preview={preview}
          busy={busy}
          onCancel={() => setPreview(null)}
          onInstall={(targetOrg) =>
            run(async () => {
              const context = preview.bundle.manifest.kind === "addon" ? null : { org: targetOrg };
              const installed = await library.install(preview, context);
              setPreview(null);
              setDone(`${installed.bundle.manifest.name}을 설치했어요.`);
            })
          }
        />
      )}
      {done && <output className="text-[13px] text-muted-foreground">{done}</output>}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
