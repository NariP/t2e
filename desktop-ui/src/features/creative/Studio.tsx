import { CountBadge } from "@/components/count-badge";
import { CreativeLibrary } from "@/components/creative-library";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useWorkspaceSelect } from "@/lib/bots";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { useOrganizations } from "@/lib/orgs";
import { call } from "@/lib/workspace";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Asset, Gallery, Preview } from "../storage/WorkspaceMedia";
import { Progress, useProgress } from "./Progress";
export type Item = Asset & { category: "project" | "generated" | "attachment" };
export type Library = {
  items: Item[];
  total: number;
  unavailable: string[];
};
function canShowThumbnail(item: Item) {
  return item.bytes <= 4 * 1024 * 1024 && /\.(jpe?g|png|webp|avif|gif)$/iu.test(item.name);
}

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
  const hide = useHide();
  const organizations = useOrganizations().filter((o) => !hidesOrg(hide, o.id));
  const [all, choose] = useState(!thread);
  const [org, filter] = useState("all");
  const ids = organizations.filter((o) => !all || org === "all" || o.id === org).map((o) => o.id);
  const { rows, error, revision } = useProgress(ids);
  const here = rows.filter((row) => row.thread === thread);
  const [search, write] = useState("");
  const [kind, select] = useState("");
  const selected = all ? undefined : thread;
  const filters = { organizations: ids, thread: selected, kind, search };
  return (
    <section className="generation-panel" aria-label="생성 현황">
      <div className="generation-controls">
        <Button
          size="sm"
          variant={all ? "ghost" : "secondary"}
          disabled={!thread}
          aria-pressed={!all}
          onClick={() => choose(false)}
        >
          이 대화
        </Button>
        <Button
          size="sm"
          variant={all ? "secondary" : "ghost"}
          aria-pressed={all}
          onClick={() => choose(true)}
        >
          모든 대화
          <CountBadge count={rows.length - here.length} aria-label="다른 대화의 작업" />
        </Button>
      </div>
      {all && (
        <Select
          label="소재 조직"
          value={org}
          onValueChange={filter}
          options={[
            { value: "all", label: "모든 조직" },
            ...organizations.map((o) => ({ value: o.id, label: o.name })),
          ]}
        />
      )}
      <ErrorLine>{error}</ErrorLine>
      <Progress rows={all ? rows : here} writable={writable} close={close} />
      <strong>완성된 결과</strong>
      <Label className="flex flex-col gap-1">
        소재 검색
        <Input maxLength={200} value={search} onChange={(e) => write(e.currentTarget.value)} />
      </Label>
      <Select
        label="소재 종류"
        value={kind}
        onValueChange={select}
        options={[
          { value: "", label: "모든 종류" },
          { value: "image", label: "이미지" },
          { value: "video", label: "영상" },
          { value: "audio", label: "음악" },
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
          call<Library>("creative_index", {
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
        <p key={name}>열 수 없는 프로젝트 · {name}</p>
      ))}
      <ul className="flex min-w-0 flex-col gap-1">
        {data?.items.map((item) => (
          <li key={key(item)}>
            <Button variant="ghost" onClick={() => show(item)}>
              {canShowThumbnail(item) && <Thumbnail item={item} ko />}
              {item.name}
            </Button>
          </li>
        ))}
      </ul>
      {offset > 0 && (
        <Button variant="outline" onClick={() => page((n) => Math.max(0, n - 60))}>
          이전 페이지
        </Button>
      )}
      {data && offset + 60 < data.total && (
        <Button variant="outline" onClick={() => page((n) => n + 60)}>
          다음 페이지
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
          language="ko"
        />
      )}
      {pinned && (
        <aside aria-label="패널 소재">
          <h3>{pinned.name}</h3>
          <Preview asset={pinned} thread="" zoom={100} language="ko" />
          <Button variant="ghost" onClick={() => pin(null)}>
            패널에서 닫기
          </Button>
        </aside>
      )}
    </>
  );
}
