import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type PanelId, useWorkbench } from "@/components/workbench";
import { attempt } from "@/lib/attempt";
import { useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import {
  type Catalog,
  type SourcePreview,
  library,
  recommendedList,
  reviewedPackage,
} from "../artifacts/client";
import { AddonSettingsSection } from "./AddonSettingsSection";
import { addonPanelId, builtinOf, useInstalledAddons } from "./model";

const panelBuiltins: string[] = ["simulator", "deployments", "create", "polish", "usage"];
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
  onInstall: () => void;
  onCancel: () => void;
}) {
  const m = preview.bundle.manifest;
  const actions = (m.scripts ?? []).map((entry) => {
    const doc = preview.bundle.files[entry];
    const steps = doc?.type === "steps" ? doc.steps.join(" → ") : entry;
    const calls = doc?.type === "steps" ? (doc.calls ?? []) : [];
    return `${steps}${calls.length ? ` · 커넥터 동작 ${calls.map((c) => c.action).join(", ")}` : ""}`;
  });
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
        {m.kind !== "addon" ? (
          <p role="alert" className="text-[13px] text-destructive">
            애드온 패키지가 아니에요.
          </p>
        ) : (
          <Button disabled={busy} onClick={onInstall}>
            설치
          </Button>
        )}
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const run = (task: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setDone("");
    void attempt(
      task,
      (e) => setError(e instanceof Error ? e.message : String(e)),
      () => setBusy(false),
    );
  };
  const loadCatalog = () =>
    run(async () => {
      setCatalog(await recommendedList());
    });
  useEffect(loadCatalog, []);
  return (
    <div className="flex flex-col">
      <section className="settings-section" aria-label="설치한 애드온">
        <h3>설치한 애드온</h3>
        {items.length === 0 && <p className="muted">설치한 애드온이 없어요.</p>}
        <ul className="flex flex-col divide-y divide-border empty:hidden">
          {items.map((item) => {
            const m = item.bundle.manifest;
            const targets = openTargets(item);
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 text-sm"
              >
                <strong className="font-medium">
                  {m.name} {m.version}
                </strong>
                <small className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {sourceName(item.origin ?? "")}
                </small>
                {targets.map((panel) => (
                  <Button key={panel.id} variant="outline" size="sm" onClick={() => open(panel.id)}>
                    {panel.title} 열기
                  </Button>
                ))}
              </li>
            );
          })}
        </ul>
      </section>
      <AddonSettingsSection />
      <section className="settings-section items-start" aria-label="추천 애드온">
        <h3>추천 목록</h3>
        <p className="muted">운영자가 저장소·커밋·등록 동작을 확인한 버전만 올라와요.</p>
        <Button variant="ghost" disabled={busy} onClick={loadCatalog}>
          추천 목록 새로고침
        </Button>
        {catalog && catalog.packages.length === 0 && (
          <p className="muted">아직 등재된 애드온이 없어요.</p>
        )}
        <ul className="flex w-full flex-col divide-y divide-border empty:hidden">
          {catalog?.packages.map((p) => (
            <li
              key={p.packageId}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 text-sm"
            >
              <span className="min-w-0 flex-1">
                {p.name} · {p.repository} · {p.commit.slice(0, 12)}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    setPreview(await reviewedPackage(p.packageId));
                  })
                }
              >
                {p.name} 확인
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <section className="settings-section" aria-label="직접 설치">
        <h3>Git 주소나 폴더로 설치</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-60 flex-1 flex-col gap-1.5 text-[13px] font-medium">
            Git 주소
            <Input value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <Button
            disabled={busy || !url.trim()}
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
      {preview && (
        <Preview
          preview={preview}
          busy={busy}
          onCancel={() => setPreview(null)}
          onInstall={() =>
            run(async () => {
              const installed = await library.install(preview, null);
              setPreview(null);
              setDone(`${installed.bundle.manifest.name}을 설치했어요.`);
            })
          }
        />
      )}
      {done && <output className="text-[13px] text-muted-foreground">{done}</output>}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
