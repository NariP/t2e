import { CountBadge } from "@/components/count-badge";
import { CreativeLibrary } from "@/components/creative-library";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useWorkspaceSelect } from "@/lib/bots";
import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import type { CreativeIndex, CreativeItem } from "@/lib/ipc.generated";
import { useOrganizations } from "@/lib/orgs";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Language, useText } from "../organizations/language";
import { type Asset, Gallery, Preview } from "../storage/WorkspaceMedia";
import { Progress, useProgress } from "./Progress";
export type Item = CreativeItem;
export type Library = Omit<CreativeIndex, "threads">;
function canShowThumbnail(item: Item) {
  return item.bytes <= 4 * 1024 * 1024 && /\.(jpe?g|png|webp|avif|gif)$/iu.test(item.name);
}

const key = (v: Asset) => JSON.stringify([v.digest, v.thread ?? v.source?.project, v.name]);
function Thumbnail({ item, language }: { item: Item; language: Language }) {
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
      {seen && <Preview asset={item} thread="" zoom={100} language={language} />}
    </span>
  );
}
const EVERY_ORGANIZATION = "all";
type PanelProps = { thread: string; writable?: boolean; close?: () => void };
export function GenerationPanel({ botId, ...props }: PanelProps & { botId?: string }) {
  const chat = useWorkspaceSelect(
    (data) => botId && data.bots?.find((b) => b.id === botId)?.chatSessionId,
    Object.is,
  );
  const thread = chat || props.thread;
  return <ConversationResults key={thread} {...props} thread={thread} />;
}
function ConversationResults({ thread, writable = true, close }: PanelProps) {
  const t = useText();
  const hide = useHide();
  const organizations = useOrganizations().filter((o) => !hidesOrg(hide, o.id));
  const [all, choose] = useState(!thread);
  const [org, filter] = useState(EVERY_ORGANIZATION);
  const ids = organizations
    .filter((o) => !all || org === EVERY_ORGANIZATION || o.id === org)
    .map((o) => o.id);
  const { rows, error, revision } = useProgress(ids);
  const here = rows.filter((row) => row.sessionId === thread);
  const [search, write] = useState("");
  const [kind, select] = useState("");
  const selected = all ? undefined : thread;
  const isEveryOrganization = !all || org === EVERY_ORGANIZATION;
  const scopes = isEveryOrganization ? [...ids, EVERY_ORGANIZATION] : ids;
  const filters = { organizations: scopes, thread: selected, kind, search };
  return (
    <section className="generation-panel" aria-label={t("Creation status", "생성 현황")}>
      <div className="generation-controls">
        <Button
          size="sm"
          variant={all ? "ghost" : "secondary"}
          disabled={!thread}
          aria-pressed={!all}
          onClick={() => choose(false)}
        >
          {t("This chat", "이 대화")}
        </Button>
        <Button
          size="sm"
          variant={all ? "secondary" : "ghost"}
          aria-pressed={all}
          onClick={() => choose(true)}
        >
          {t("All chats", "모든 대화")}
          <CountBadge
            count={rows.length - here.length}
            aria-label={t("Tasks in other chats", "다른 대화의 작업")}
          />
        </Button>
      </div>
      {all && (
        <Select
          label={t("Asset organization", "소재 조직")}
          value={org}
          onValueChange={filter}
          options={[
            { value: EVERY_ORGANIZATION, label: t("All organizations", "모든 조직") },
            ...organizations.map((o) => ({ value: o.id, label: o.name })),
          ]}
        />
      )}
      <ErrorLine>{error}</ErrorLine>
      <Progress rows={all ? rows : here} writable={writable} close={close} />
      <strong>{t("Finished results", "완성된 결과")}</strong>
      <Label className="flex flex-col gap-1">
        {t("Search assets", "소재 검색")}
        <Input maxLength={200} value={search} onChange={(e) => write(e.currentTarget.value)} />
      </Label>
      <Select
        label={t("Asset type", "소재 종류")}
        value={kind}
        onValueChange={select}
        options={[
          { value: "", label: t("All types", "모든 종류") },
          { value: "image", label: t("Image", "이미지") },
          { value: "video", label: t("Video", "영상") },
          { value: "audio", label: t("Music", "음악") },
        ]}
      />
      <Results key={JSON.stringify([ids, selected, hide])} {...filters} revision={revision} />
      <CreativeLibrary key={JSON.stringify(filters)} {...filters} />
    </section>
  );
}
function Results({
  organizations,
  thread,
  kind,
  search,
  revision,
}: { organizations: string[]; thread?: string; kind: string; search: string; revision: number }) {
  const t = useText();
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  const [offset, page] = useState(0);
  const [data, set] = useState<Library>();
  const [error, fail] = useState("");
  const [selected, show] = useState<Asset | null>(null);
  const [pinned, pin] = useState<Asset | null>(null);
  const ids = JSON.stringify(organizations);
  const query = JSON.stringify([search, kind]);
  const [previous, remember] = useState(query);
  if (previous !== query) {
    remember(query);
    page(0);
    set(undefined);
  }
  const run = useRef(0);
  const reload = useCallback(async () => {
    const id = ++run.current;
    try {
      const orgs: string[] = JSON.parse(ids);
      const lists = await Promise.all(
        orgs.map((organization) =>
          call("creative_index", {
            organization,
            thread,
            search,
            offset,
            kind: kind || undefined,
          }),
        ),
      );
      if (id === run.current) {
        set({
          items: lists.flatMap((v) => v.items),
          total: Math.max(0, ...lists.map((v) => v.total)),
          unavailable: lists.flatMap((v) => v.unavailable),
        });
        fail("");
      }
    } catch (e) {
      if (id === run.current) fail(String(e));
    }
  }, [ids, thread, kind, search, offset]);
  useEffect(() => {
    const timer = setTimeout(() => void reload(), search || revision ? 150 : 0);
    return () => {
      run.current++;
      clearTimeout(timer);
    };
  }, [reload, search, revision]);
  return (
    <>
      <ErrorLine>{error}</ErrorLine>
      {data?.unavailable.map((name) => (
        <p key={name}>
          {t("Project that cannot be opened · {name}", "열 수 없는 프로젝트 · {name}", { name })}
        </p>
      ))}
      <ul className="flex min-w-0 flex-col gap-1">
        {data?.items.map((item) => (
          <li key={key(item)}>
            <Button variant="ghost" onClick={() => show(item)}>
              {canShowThumbnail(item) && <Thumbnail item={item} language={language} />}
              {item.name}
            </Button>
          </li>
        ))}
      </ul>
      {offset > 0 && (
        <Button variant="outline" onClick={() => page((n) => Math.max(0, n - 60))}>
          {t("Previous page", "이전 페이지")}
        </Button>
      )}
      {data && offset + 60 < data.total && (
        <Button variant="outline" onClick={() => page((n) => n + 60)}>
          {t("Next page", "다음 페이지")}
        </Button>
      )}
      {selected && data && (
        <Gallery
          items={data.items}
          thread=""
          asset={selected}
          onClose={() => show(null)}
          onSelect={show}
          onPin={(v) => {
            pin(v);
            show(null);
          }}
          language={language}
        />
      )}
      {pinned && (
        <aside aria-label={t("Pinned asset", "패널 소재")}>
          <h3>{pinned.name}</h3>
          <Preview asset={pinned} thread="" zoom={100} language={language} />
          <Button variant="ghost" onClick={() => pin(null)}>
            {t("Close from panel", "패널에서 닫기")}
          </Button>
        </aside>
      )}
    </>
  );
}
