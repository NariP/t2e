import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { publishOnSuccess } from "@/lib/signals";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { attempt } from "../attempt";
import { selectConnectorKey } from "../organizations/connector-keys";
import type { Account } from "../organizations/policy";
import { useDirectory } from "../organizations/store";
import { Collector } from "./Collector";

type Language = "en" | "ko";
type Source = { partialSearch?: boolean; id: string; name: string; service: string; place: string };
type Notice = {
  id: number;
  title: string;
  body: string;
  sender: string;
  place: string;
  bucket: string;
  score: number;
  unread: boolean;
  canReply: boolean;
  todo: number | null;
  sourceName: string;
  replyState: string | null;
};
type Reply = { ticket: string; source: string; target: string; body: string };
type Rule = {
  field: "subject" | "sender" | "place" | "body";
  term: string;
  label: "hide" | "normal" | "important" | "reply";
};
type RuleRow = Rule & { id: number };
const action = <T,>(request: Record<string, unknown>) =>
  publishOnSuccess("inbox_action", { request }, invoke<T>("inbox_action", { request }));
const providerServices: Record<string, string> = {
  googleCalendar: "calendar",
  googleGmail: "gmail",
  slack: "slack",
  notion: "notion",
  figma: "figma",
  telegram: "telegram",
};

export function Sources({
  org,
  language,
  accounts,
  onDone,
}: { org: string; language: Language; accounts: Account[]; onDone: () => void }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [items, setItems] = useState<Artifact[]>([]);
  const [id, idSet] = useState("");
  const [name, setName] = useState("");
  const [service, setService] = useState("generic");
  const [account, setAccount] = useState("");
  const [read, setRead] = useState("");
  const [reply, setReply] = useState("");
  const [target, setTarget] = useState("");
  const [place, setPlace] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    library
      .list({ organization: org })
      .then((list) => {
        if (live) setItems(list.filter((a) => a.bundle.manifest.kind === "connector"));
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  const item = items.find((v) => v.id === id);
  const actions = item?.bundle.manifest.actions ?? [];
  function pick(value: string) {
    const found = items.find((i) => i.id === value);
    idSet(value);
    if (!found) return;
    const m = found.bundle.manifest;
    const known = String(m.provider ?? "generic");
    const serviceName = providerServices[known];
    setService(typeof serviceName === "string" ? serviceName : "generic");
    setRead(
      known === "googleCalendar"
        ? "today"
        : (m.actions?.find((a) => a.operation === "read")?.id ?? ""),
    );
    setReply(m.actions?.find((a) => a.id === "reply" && a.operation === "create")?.id ?? "");
    setName(m.name);
    setAccount("");
    setTarget("");
    setPlace("");
  }
  async function save() {
    if (!item) return;
    setError("");
    setBusy(true);
    await attempt(
      async () => {
        const manifest = item.bundle.manifest;
        let selected = account || null;
        if (!selected && manifest.requiresAuth && manifest.baseUrl) {
          const choice = await selectConnectorKey(
            item.id,
            org,
            new URL(manifest.baseUrl).origin,
            true,
          );
          if (choice.kind !== "ready")
            throw Error(
              t(
                "Choose a bound account for this source.",
                "이 소스에 연결된 계정을 선택해 주세요.",
              ),
            );
          selected = choice.id;
        }
        await action({
          kind: "saveSource",
          organization: org,
          name,
          service,
          connector: item.id,
          revision: item.revision,
          readAction: read,
          replyAction: reply || null,
          account: selected,
          target,
          place,
        });
        onDone();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const canRegister = !!read && !!name.trim() && !busy;
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">
          {t("Add notification source", "알림 소스 등록")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3 px-5">
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Connector", "커넥터")}
          <Select
            label={t("Connector", "커넥터")}
            value={id}
            onValueChange={pick}
            options={[
              { value: "", label: t("Select a connector", "커넥터 선택") },
              ...items.map((v) => ({ value: v.id, label: v.bundle.manifest.name })),
            ]}
          />
        </Label>
        {!items.length && (
          <Button
            variant="outline"
            onClick={() => {
              window.location.hash = "artifacts";
            }}
          >
            {t("Open connector library", "커넥터 목록 열기")}
          </Button>
        )}
        {item && (
          <>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Source name", "소스 이름")}
              <Input value={name} onChange={(e) => setName(e.currentTarget.value)} />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Service", "서비스")}
              <Select
                label={t("Service", "서비스")}
                value={service}
                onValueChange={setService}
                options={[
                  "generic",
                  "gmail",
                  "calendar",
                  "slack",
                  "notion",
                  "figma",
                  "telegram",
                ].map((k) => ({ value: k, label: k }))}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Read action", "조회 동작")}
              <Select
                label={t("Read action", "조회 동작")}
                disabled={service === "calendar"}
                value={read}
                onValueChange={setRead}
                options={actions
                  .filter((a) => a.operation === "read")
                  .map((a) => ({ value: a.id, label: a.title }))}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Reply action", "답장 동작")}
              <Select
                label={t("Reply action", "답장 동작")}
                disabled={service === "calendar"}
                value={reply}
                onValueChange={setReply}
                options={[
                  { value: "", label: t("Read only", "읽기 전용") },
                  ...actions
                    .filter((a) => a.operation === "create")
                    .map((a) => ({ value: a.id, label: a.title })),
                ]}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Account", "계정")}
              <Select
                label={t("Account", "계정")}
                value={account}
                onValueChange={setAccount}
                options={[
                  { value: "", label: t("Use connector binding", "커넥터에 연결한 계정") },
                  ...accounts
                    .filter((v) => !v.archived && !v.needsReconnect && v.scope.includes(org))
                    .map((v) => ({ value: v.id, label: v.label })),
                ]}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Channel, page or file ID", "채널·페이지·파일 ID")}
              <Input value={target} onChange={(e) => setTarget(e.currentTarget.value)} />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Channel or location name", "채널 또는 위치 이름")}
              <Input value={place} onChange={(e) => setPlace(e.currentTarget.value)} />
            </Label>
            <Button disabled={!canRegister} onClick={() => void save()}>
              {t("Register source", "소스 등록")}
            </Button>
          </>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
function OrganizationInbox({
  org,
  language,
  accounts,
}: { org: string; language: Language; accounts: Account[] }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [sources, setSources] = useState<Source[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [ruleForm, setRuleForm] = useState(false);
  const [field, setField] = useState("subject");
  const [label, setLabel] = useState("important");
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [unread, setUnread] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [reply, setReply] = useState("");
  const [draft, setDraft] = useState<Reply | null>(null);
  const [removal, setRemoval] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(
    () =>
      Promise.all([
        action<Source[]>({ kind: "sources", organization: org }),
        action<RuleRow[]>({ kind: "rules", organization: org }),
        action<Notice[]>({
          kind: "list",
          organization: org,
          search,
          unread,
          includeHidden: hidden,
          offset,
        }),
      ]),
    [org, search, unread, hidden, offset],
  );
  const apply = useCallback(([s, r, n]: [Source[], RuleRow[], Notice[]]) => {
    setSources(s);
    setRules(r);
    setNotices(n);
  }, []);
  const currentRead = useRef(read);
  const generation = useRef(0);
  useEffect(() => {
    currentRead.current = read;
    const handle = ++generation.current;
    read()
      .then((v) => {
        if (handle === generation.current) apply(v);
      })
      .catch((e) => {
        if (handle === generation.current) setError(String(e));
      });
    return () => {
      generation.current++;
    };
  }, [read, apply]);
  async function task(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await fn();
        const handle = ++generation.current;
        const items = await currentRead.current();
        if (handle === generation.current) apply(items);
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const local = (kind: string, args: Record<string, unknown>) =>
    action({ kind, organization: org, ...args });
  const groups = [
    ["reply", t("Needs reply", "답장 필요")],
    ["important", t("Important", "중요")],
    ["normal", t("For information", "알아둘 것")],
    ["hide", t("Hidden by rule", "규칙으로 숨김")],
  ] as const;
  async function cancel() {
    if (draft) {
      await local("cancelReply", { ticket: draft.ticket });
    }
    setDraft(null);
    setReply("");
    setOpen(null);
  }
  return (
    <div>
      <div>
        <Button
          variant="outline"
          aria-expanded={sourcesOpen}
          onClick={() => setSourcesOpen((v) => !v)}
        >
          {t("Manage sources", "소스 관리")}
        </Button>
        <Button variant="outline" aria-expanded={ruleForm} onClick={() => setRuleForm((v) => !v)}>
          {t("Notification rules", "알림 규칙")}
        </Button>
      </div>
      {sourcesOpen && (
        <>
          <Sources
            org={org}
            language={language}
            accounts={accounts}
            onDone={() =>
              void task(async () => {
                setSourcesOpen(false);
              })
            }
          />
          {sources.length > 0 && <Collector org={org} language={language} />}
          {sources.map((s) => (
            <div key={s.id}>
              {s.name}{" "}
              <Button variant="ghost" onClick={() => setRemoval(s.id)}>
                {t("Remove source", "소스 해제")}
              </Button>
              {removal === s.id && (
                <>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {t(
                      "Remove this source and its inbox records?",
                      "이 소스와 수집한 알림을 지울까요?",
                    )}
                  </p>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void task(async () => {
                        await local("removeSource", { id: s.id });
                        setRemoval(null);
                      })
                    }
                  >
                    {t("Confirm removal", "해제 확인")}
                  </Button>
                  <Button variant="ghost" onClick={() => setRemoval(null)}>
                    {t("Cancel", "취소")}
                  </Button>
                </>
              )}
            </div>
          ))}
        </>
      )}
      {ruleForm && (
        <Card className="gap-4 rounded-[14px] py-5 shadow-none">
          <CardHeader className="px-5">
            <CardTitle className="text-[15px]">{t("Notification rules", "알림 규칙")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3 px-5">
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Match field", "조건 필드")}
              <Select
                label={t("Match field", "조건 필드")}
                value={field}
                onValueChange={setField}
                options={["subject", "sender", "place", "body"].map((f) => ({
                  value: f,
                  label: f,
                }))}
              />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Match text", "조건 문자열")}
              <Input value={term} onChange={(e) => setTerm(e.currentTarget.value)} />
            </Label>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Classification", "분류")}
              <Select
                label={t("Classification", "분류")}
                value={label}
                onValueChange={setLabel}
                options={groups.map(([key, value]) => ({ value: key, label: value }))}
              />
            </Label>
            <Button
              disabled={!term.trim() || busy}
              onClick={() =>
                void task(async () => {
                  await local("rule", { field, term, label });
                  setTerm("");
                })
              }
            >
              {t("Save rule", "규칙 저장")}
            </Button>
            <ul className="flex flex-col gap-1.5 text-[13px]">
              {rules.map((r) => (
                <li key={r.id}>
                  {r.field} · {r.term} → {groups.find(([id]) => id === r.label)?.[1]}
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void task(() => local("deleteRule", { id: r.id }))}
                  >
                    {t("Remove rule", "규칙 삭제")}
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {sources.map((s) => (
        <Button
          key={s.id}
          disabled={busy}
          variant="outline"
          onClick={() =>
            void task(() =>
              publishOnSuccess(
                "inbox_sync",
                { organization: org, id: s.id },
                invoke("inbox_sync", { organization: org, id: s.id }),
              ),
            )
          }
        >
          {t("Sync", "동기화")} · {s.name}
        </Button>
      ))}
      {sources.some((s) => s.partialSearch) && (
        <output className="text-[13px] text-muted-foreground">
          {t(
            "Some Slack searches were unavailable. Check the account’s search access and sync again.",
            "일부 Slack 검색 결과를 가져오지 못했어요. 계정 검색 권한을 확인하고 다시 동기화하세요.",
          )}
        </output>
      )}
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Search notifications", "알림 검색")}
        <Input
          value={search}
          onChange={(e) => {
            setOffset(0);
            setSearch(e.currentTarget.value);
          }}
        />
      </Label>
      <Checkbox
        checked={unread}
        onChange={(checked) => {
          setOffset(0);
          setUnread(checked);
        }}
      >
        {t("Unread only", "읽지 않은 알림만")}
      </Checkbox>
      <Checkbox
        checked={hidden}
        onChange={(checked) => {
          setOffset(0);
          setHidden(checked);
        }}
      >
        {t("Include hidden", "숨긴 알림 포함")}
      </Checkbox>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {!notices.length && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {t("No matching notifications.", "조건에 맞는 알림이 없어요.")}
        </p>
      )}
      {groups.map(([key, title]) => {
        const rows = notices.filter((n) => n.bucket === key);
        if (!rows.length) return null;
        return (
          <section key={key} aria-label={title}>
            <h2>{title}</h2>
            {rows.map((n) => (
              <Card key={n.id} className="gap-4 rounded-[14px] py-5 shadow-none">
                <CardHeader className="px-5">
                  <CardTitle className="text-[15px]">{n.title}</CardTitle>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {[n.sourceName, n.place, n.sender].filter(Boolean).join(" · ")}
                  </p>
                </CardHeader>
                <CardContent className="flex flex-col items-start gap-3 px-5">
                  <p className="text-[13px] leading-relaxed text-muted-foreground">{n.body}</p>
                  {n.replyState && (
                    <p className="text-[13px] leading-relaxed text-muted-foreground">
                      {t("Reply status", "답장 상태")} · {n.replyState}
                    </p>
                  )}
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() =>
                      void task(() =>
                        local("mark", { id: n.id, action: n.unread ? "read" : "unread" }),
                      )
                    }
                  >
                    {n.unread ? t("Mark read", "읽음 처리") : t("Mark unread", "안 읽음")}
                  </Button>
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => void task(() => local("mark", { id: n.id, action: "skip" }))}
                  >
                    {t("Skip", "넘기기")}
                  </Button>
                  <Button
                    disabled={busy || Boolean(n.todo)}
                    onClick={() =>
                      void task(() => {
                        const now = new Date();
                        const day = [
                          now.getFullYear(),
                          String(now.getMonth() + 1).padStart(2, "0"),
                          String(now.getDate()).padStart(2, "0"),
                        ].join("-");
                        return local("todo", { id: n.id, day });
                      })
                    }
                  >
                    {n.todo
                      ? t("Added to tasks", "할 일에 추가됨")
                      : t("Create task", "할 일로 만들기")}
                  </Button>
                  {n.canReply && open !== n.id && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void task(async () => {
                          await cancel();
                          setOpen(n.id);
                        })
                      }
                    >
                      {t("Reply", "답장")}
                    </Button>
                  )}
                  {open === n.id && (
                    <>
                      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                        {t("Reply text", "답장 내용")}
                        <Textarea
                          value={reply}
                          disabled={Boolean(draft) || busy}
                          onChange={(e) => setReply(e.currentTarget.value)}
                        />
                      </Label>
                      {draft && (
                        <p className="text-[13px] leading-relaxed text-muted-foreground">
                          {draft.source} · {draft.target} · {draft.body}
                        </p>
                      )}
                      <Button
                        disabled={busy || !reply.trim()}
                        onClick={() =>
                          void task(async () => {
                            if (!draft) {
                              setDraft(
                                await action<Reply>({
                                  kind: "draftReply",
                                  organization: org,
                                  id: n.id,
                                  text: reply,
                                }),
                              );
                              return;
                            }
                            await publishOnSuccess(
                              "inbox_reply",
                              { organization: org, ticket: draft.ticket },
                              invoke("inbox_reply", {
                                organization: org,
                                ticket: draft.ticket,
                              }),
                            );
                            setOpen(null);
                            setReply("");
                            setDraft(null);
                          })
                        }
                      >
                        {draft
                          ? t("Confirm and send", "확인 후 보내기")
                          : t("Review reply", "답장 검토")}
                      </Button>
                      <Button variant="outline" disabled={busy} onClick={() => void task(cancel)}>
                        {t("Cancel", "취소")}
                      </Button>
                    </>
                  )}
                </CardContent>
              </Card>
            ))}
          </section>
        );
      })}
      {(offset > 0 || notices.length === 100) && (
        <div>
          <Button disabled={offset === 0} onClick={() => setOffset((v) => Math.max(0, v - 100))}>
            {t("Previous", "이전")}
          </Button>
          <Button disabled={notices.length < 100} onClick={() => setOffset((v) => v + 100)}>
            {t("Next", "다음")}
          </Button>
        </div>
      )}
    </div>
  );
}
export default function InboxPanel({ language = "en" }: { language?: Language }) {
  const { directory, error } = useDirectory();
  const [chosen, setChosen] = useState("");
  const org =
    directory?.organizations.find((v) => v.id === (chosen || directory.current))?.id ?? "";
  return (
    <section className="notification-inbox tool-pane">
      <div className="inbox-heading">
        <div>
          <h2>{language === "ko" ? "알림함" : "Inbox"}</h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {language === "ko"
              ? "멘션, 메일, 댓글을 플랫폼별로 모았어요."
              : "Mentions, mail and comments by platform."}
          </p>
        </div>
        <div className="tool-controls">
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {language === "ko" ? "알림 조직" : "Inbox organization"}
            <Select
              label={language === "ko" ? "알림 조직" : "Inbox organization"}
              value={org}
              onValueChange={setChosen}
              options={[
                { value: "", label: language === "ko" ? "조직 선택" : "Select an organization" },
                ...(directory?.organizations.map((v) => ({ value: v.id, label: v.name })) ?? []),
              ]}
            />
          </Label>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {org && directory && (
        <OrganizationInbox key={org} org={org} language={language} accounts={directory.accounts} />
      )}
    </section>
  );
}
