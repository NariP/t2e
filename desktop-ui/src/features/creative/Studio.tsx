import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useHostEvent } from "@/lib/host-events";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePreferences } from "../organizations/preferences-store";
import { useDirectory } from "../organizations/store";
import { type Asset, Gallery, Preview } from "../storage/WorkspaceMedia";
import { Generation } from "./Generation";
export type Item = Asset & { category: "project" | "generated" | "attachment" };
export type Library = {
  items: Item[];
  total: number;
  threads: { id: string; title: string; space: string }[];
  unavailable: string[];
};
const key = (v: Asset) => JSON.stringify([v.digest, v.thread ?? v.source?.project, v.name]);
function Thumbnail({ item, ko }: { item: Item; ko: boolean }) {
  const target = useRef<HTMLSpanElement>(null);
  const [seen, set] = useState(false);
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    if (!window.IntersectionObserver) {
      set(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        set(true);
        observer.disconnect();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={target} className="result-thumbnail">
      {seen && <Preview asset={item} thread="" zoom={100} language={ko ? "ko" : "en"} />}
    </span>
  );
}
export function Studio({ org, ko }: { org: string; ko: boolean }) {
  const [search, write] = useState("");
  const [offset, page] = useState(0);
  const run = useRef(0);
  const [data, set] = useState<Library | null>(null);
  const [selected, show] = useState<Item | null>(null);
  const [pinned, pin] = useState<Asset | null>(null);
  const [error, fail] = useState("");
  const t = (en: string, kr: string) => (ko ? kr : en);
  const reload = useCallback(async () => {
    const id = ++run.current;
    fail("");
    try {
      const value = await invoke<Library>("creative_index", { organization: org, search, offset });
      if (run.current === id) set(value);
    } catch (e) {
      if (run.current === id) fail(String(e));
    }
  }, [org, search, offset]);
  useHostEvent("t2e:jobs", () => {
    void reload();
  });
  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        void reload();
      },
      search ? 150 : 0,
    );
    return () => {
      run.current++;
      window.clearTimeout(timer);
    };
  }, [reload, search]);
  const lang = ko ? "ko" : "en";
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Find materials", "소재 검색")}
        <Input
          maxLength={200}
          value={search}
          onChange={(e) => {
            write(e.currentTarget.value);
            page(0);
          }}
        />
      </Label>
      <Button variant="outline" onClick={() => void reload()}>
        {t("Refresh materials", "소재 새로고침")}
      </Button>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {data && (
        <>
          <Generation org={org} ko={ko} threads={data.threads} />
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("Materials", "소재")} · {data.total}
          </p>
          {data.unavailable.map((name) => (
            <p key={name}>
              {t("Unavailable project", "열 수 없는 프로젝트")} · {name}
            </p>
          ))}
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {data.items.map((item) => (
              <li key={key(item)}>
                <Button variant="ghost" onClick={() => show(item)}>
                  {item.bytes <= 4 * 1024 * 1024 &&
                    /\.(jpe?g|png|webp|avif|gif)$/iu.test(item.name) && (
                      <Thumbnail item={item} ko={ko} />
                    )}
                  {item.name}
                </Button>{" "}
                <span>
                  {item.category === "project"
                    ? t("Project", "프로젝트")
                    : item.category === "generated"
                      ? t("Generated", "생성 결과")
                      : t("Attachment", "대화 첨부")}
                </span>
              </li>
            ))}
          </ul>
          {offset > 0 && (
            <Button variant="outline" onClick={() => page((n) => Math.max(0, n - 60))}>
              {t("Previous page", "이전 페이지")}
            </Button>
          )}
          {offset + data.items.length < data.total && (
            <Button variant="outline" onClick={() => page((n) => n + 60)}>
              {t("Next page", "다음 페이지")}
            </Button>
          )}
          {selected && (
            <Gallery
              items={data.items}
              thread=""
              asset={selected}
              onClose={() => show(null)}
              onSelect={(v) => show(v as Item)}
              onPin={(v) => {
                pin(v);
                show(null);
              }}
              language={lang}
            />
          )}
        </>
      )}
      {pinned && (
        <aside aria-label={t("Pinned material", "패널 소재")}>
          <h3 className="text-sm font-semibold">{pinned.name}</h3>
          <Preview asset={pinned} thread="" zoom={100} language={lang} />
          <Button variant="ghost" onClick={() => pin(null)}>
            {t("Unpin", "패널에서 닫기")}
          </Button>
        </aside>
      )}
    </section>
  );
}
export function CreativeStudio() {
  const { directory } = useDirectory();
  const hidden = usePreferences().value?.privacy;
  const [chosen, choose] = useState("");
  const org = directory?.organizations.find((o) => o.id === (chosen || directory.current))?.id;
  const ko = document.documentElement.lang === "ko";
  return (
    <>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {ko ? "소재 조직" : "Studio organization"}
        <Select
          label={ko ? "소재 조직" : "Studio organization"}
          value={org ?? ""}
          onValueChange={choose}
          options={[
            { value: "", label: ko ? "조직 선택" : "Select an organization" },
            ...(directory?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []),
          ]}
        />
      </Label>
      {org && (
        <Studio key={JSON.stringify([org, hidden?.enabled && hidden.bots])} org={org} ko={ko} />
      )}
    </>
  );
}
