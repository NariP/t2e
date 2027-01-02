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
import { type Language, type Text, useDisplayLanguage, useText } from "../organizations/language";
import { useDirectory } from "../organizations/store";
import { AddonSettingsSection } from "./AddonSettingsSection";
import { addonPanelId, builtinOf, useInstalledAddons } from "./model";
import { addonName, addonTitle } from "./names";

const panelBuiltins: string[] = ["simulator", "deployments", "usage"];
function openTargets(item: Artifact, language: Language): { id: PanelId; title: string }[] {
  const m = item.bundle.manifest;
  const builtin = builtinOf(item);
  if (!builtin)
    return (m.panels ?? []).map((p) => ({
      id: addonPanelId(item.id, p.id),
      title: addonTitle(p, language),
    }));
  if (!panelBuiltins.includes(builtin)) return [];
  const first = m.panels?.[0];
  return [
    { id: builtin as PanelId, title: first ? addonTitle(first, language) : addonName(m, language) },
  ];
}
const sources = (t: Text): [string, string][] => [
  ["git:", "Git"],
  ["market:", t("Recommended list", "추천 목록")],
  ["local:", t("Local folder", "로컬 폴더")],
];
const sourceName = (t: Text, origin: string) => {
  const match = sources(t).find(([prefix]) => origin.startsWith(prefix));
  return match ? `${match[1]} · ${origin.slice(match[0].length)}` : origin;
};

const placementName = (t: Text, placement: string | undefined) =>
  placement === "menu" ? t("Menu", "메뉴") : t("Button", "버튼");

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
  const t = useText();
  const language = useDisplayLanguage();
  const m = preview.bundle.manifest;
  const { directory } = useDirectory();
  const none = t("None", "없음");
  const [selected, setSelected] = useState("");
  const organizations = directory?.organizations ?? ORGS;
  const targetOrg = selected || directory?.current || PERSONAL;
  const validTarget = organizations.some((org) => org.id === targetOrg);
  const actions = (m.scripts ?? []).map((entry) => {
    const doc = preview.bundle.files[entry];
    const steps = doc?.type === "steps" ? doc.steps.join(" → ") : entry;
    const calls = doc?.type === "steps" ? (doc.calls ?? []) : [];
    if (!calls.length) return steps;
    return t("{steps} · Connector actions {actions}", "{steps} · 커넥터 동작 {actions}", {
      steps,
      actions: calls.map((c) => c.action).join(", "),
    });
  });
  for (const action of m.actions ?? []) actions.push(action.title);
  return (
    <section
      className="addon-preview flex flex-col items-start gap-3 rounded-lg border border-border p-4"
      aria-label={t("Review before install", "설치 전 확인")}
    >
      <h4 className="text-sm font-semibold">
        {addonName(m, language)} {m.version}
      </h4>
      <dl className="grid w-full gap-1.5 text-[13px] [&_dt]:w-12 [&_dt]:shrink-0 [&_dt]:text-muted-foreground">
        <div>
          <dt>{t("Source", "출처")}</dt>
          <dd>{sourceName(t, preview.origin)}</dd>
        </div>
        <div>
          <dt>{t("Version", "버전")}</dt>
          <dd>
            {preview.commit
              ? t("{version} · Commit {commit}", "{version} · 커밋 {commit}", {
                  version: m.version,
                  commit: preview.commit,
                })
              : m.version}
          </dd>
        </div>
        <div>
          <dt>{t("Screen", "화면")}</dt>
          <dd>{(m.panels ?? []).map((p) => addonTitle(p, language)).join(", ") || none}</dd>
        </div>
        <div>
          <dt>{t("Header", "헤더")}</dt>
          <dd>
            {(m.headers ?? [])
              .map((h) => `${addonTitle(h, language)} (${placementName(t, h.placement)})`)
              .join(", ") || none}
          </dd>
        </div>
        <div>
          <dt>{t("Action", "동작")}</dt>
          <dd>{actions.join(" / ") || none}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {m.kind !== "addon" && (
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">
            {t("Organization to install in", "설치할 조직")}
            <Select
              label={t("Organization to install in", "설치할 조직")}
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
          {t("Install", "설치")}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t("Cancel", "취소")}
        </Button>
      </div>
    </section>
  );
}

export function AddonsManager() {
  const t = useText();
  const language = useDisplayLanguage();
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
      <section className="settings-section" aria-label={t("Installed add-ons", "설치한 애드온")}>
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Installed add-ons", "설치한 애드온")}</h3>
            <p className="settings-hint">
              {t(
                "Extra screens and action modules installed in this profile.",
                "현재 프로필에 설치된 확장 화면과 동작 모듈입니다.",
              )}
            </p>
          </div>
        </div>
        <div className="settings-card overflow-hidden">
          {items.length === 0 ? (
            <div className="settings-row">
              <p className="settings-hint">
                {t("No add-ons installed.", "설치한 애드온이 없어요.")}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-border empty:hidden">
              {items.map((item) => {
                const m = item.bundle.manifest;
                const targets = openTargets(item, language);
                return (
                  <li key={item.id} className="settings-row">
                    <div className="settings-label">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span className="font-medium">{addonName(m, language)}</span>
                        <span className="settings-pill is-brand">{m.version}</span>
                      </span>
                      <small className="min-w-0 truncate">{sourceName(t, item.origin ?? "")}</small>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {targets.map((panel) => (
                        <Button
                          key={panel.id}
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("Open {title}", "{title} 열기", { title: panel.title })}
                          title={t("Open {title}", "{title} 열기", { title: panel.title })}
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
      <section
        className="settings-section"
        aria-label={t("Recommended add-ons and connectors", "추천 애드온 및 커넥터")}
      >
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Recommended list and manual install", "추천 목록 및 직접 설치")}</h3>
            <p className="settings-hint">
              {t(
                "Review and install checked packages, or load one yourself from a Git address or a local folder.",
                "검토된 패키지를 확인하고 설치하거나 Git 주소·로컬 폴더에서 직접 불러옵니다.",
              )}
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            aria-label={t("Refresh recommended list", "추천 목록 새로고침")}
            title={t("Refresh recommended list", "추천 목록 새로고침")}
            onClick={loadCatalog}
          >
            <RefreshCw />
          </Button>
        </div>
        <div className="settings-card overflow-hidden">
          {catalog && catalog.packages.length === 0 && (
            <div className="settings-row">
              <p className="settings-hint">
                {t(
                  "No add-ons or connectors listed yet.",
                  "아직 등재된 애드온이나 커넥터가 없어요.",
                )}
              </p>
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
                    aria-label={t("Review {name}", "{name} 확인", { name: p.name })}
                    onClick={() =>
                      run(async () => {
                        setPreview(await reviewedPackage(p.packageId));
                      })
                    }
                  >
                    {t("Review install", "설치 확인")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <section className="settings-row" aria-label={t("Manual install", "직접 설치")}>
            <div className="settings-label">
              <span>
                {t(
                  "Install from a Git address or local folder",
                  "Git 주소 · 로컬 폴더로 직접 설치",
                )}
              </span>
              <small>
                {t(
                  "Installs after you check what changes on the permission review card.",
                  "사전 권한 검토 카드에서 변경 범위를 확인한 뒤 설치합니다.",
                )}
              </small>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <label className="w-52">
                <span className="sr-only">{t("Git address", "Git 주소")}</span>
                <Input
                  value={url}
                  placeholder={"https://github.com/..." as const}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <Button
                size="sm"
                disabled={busy || !url.trim()}
                aria-label={t("Check repository", "저장소 확인")}
                onClick={() =>
                  run(async () => {
                    setPreview(await library.git(url.trim()));
                  })
                }
              >
                {t("Check repository", "저장소 확인")}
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
                {t("Open folder", "폴더 열기")}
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
              setDone(
                t("Installed {name}.", "{name}을 설치했어요.", {
                  name: addonName(installed.bundle.manifest, language),
                }),
              );
            })
          }
        />
      )}
      {done && <output className="text-[13px] text-muted-foreground">{done}</output>}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
