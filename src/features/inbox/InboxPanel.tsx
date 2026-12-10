import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { selectConnectorKey } from "../organizations/connector-keys";
import type { Account } from "../organizations/policy";
import { useDirectory } from "../organizations/store";
import { Collector } from "./Collector";
import type { Rule } from "./rules";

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
type RuleRow = Rule & { id: number };
const action = <T,>(request: Record<string, unknown>) => invoke<T>("inbox_action", { request });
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
    setService(
      known === "googleCalendar"
        ? "calendar"
        : known === "googleGmail"
          ? "gmail"
          : ["slack", "notion", "figma", "telegram"].includes(known)
            ? known
            : "generic",
    );
    setRead(
      known === "googleCalendar"
        ? "today"
        : (m.actions?.find((a) => a.operation === "read")?.id ?? ""),
    );
    setReply(m.actions?.find((a) => a.id === "reply" && a.operation === "create")?.id ?? "");
    setName(m.name);
    setAccount("");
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
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Add notification source", "알림 소스 등록")}</CardTitle>
      </CardHeader>
      <CardContent>
        <Label>
          {t("Connector", "커넥터")}
          <Select value={id} onChange={(e) => pick(e.currentTarget.value)}>
            <option value="">{t("Select a connector", "커넥터 선택")}</option>
            {items.map((v) => (
              <option key={v.id} value={v.id}>
                {v.bundle.manifest.name}
              </option>
            ))}
          </Select>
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
            <Label>
              {t("Source name", "소스 이름")}
              <Input value={name} onChange={(e) => setName(e.currentTarget.value)} />
            </Label>
            <Label>
              {t("Service", "서비스")}
              <Select value={service} onChange={(e) => setService(e.currentTarget.value)}>
                {["generic", "gmail", "calendar", "slack", "notion", "figma", "telegram"].map(
                  (k) => (
                    <option key={k}>{k}</option>
                  ),
                )}
              </Select>
            </Label>
            <Label>
              {t("Read action", "조회 동작")}
              <Select
                disabled={service === "calendar"}
                value={read}
                onChange={(e) => setRead(e.currentTarget.value)}
              >
                {actions
                  .filter((a) => a.operation === "read")
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
              </Select>
            </Label>
            <Label>
              {t("Reply action", "답장 동작")}
              <Select
                disabled={service === "calendar"}
                value={reply}
                onChange={(e) => setReply(e.currentTarget.value)}
              >
                <option value="">{t("Read only", "읽기 전용")}</option>
                {actions
                  .filter((a) => a.operation === "create")
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
              </Select>
            </Label>
            <Label>
              {t("Account", "계정")}
              <Select value={account} onChange={(e) => setAccount(e.currentTarget.value)}>
                <option value="">{t("Use connector binding", "커넥터에 연결한 계정")}</option>
                {accounts
                  .filter((v) => !v.archived && !v.needsReconnect && v.scope.includes(org))
                  .map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
              </Select>
            </Label>
            <Label>
              {t("Channel, page or file ID", "채널·페이지·파일 ID")}
              <Input value={target} onChange={(e) => setTarget(e.currentTarget.value)} />
            </Label>
            <Label>
              {t("Channel or location name", "채널 또는 위치 이름")}
              <Input value={place} onChange={(e) => setPlace(e.currentTarget.value)} />
            </Label>
            <Button disabled={!read || !name.trim() || busy} onClick={() => void save()}>
              {t("Register source", "소스 등록")}
            </Button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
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
        window.dispatchEvent(new CustomEvent("t2e:notice-change", { detail: org }));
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
  ];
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
                  <p>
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
        <Card>
          <CardHeader>
            <CardTitle>{t("Notification rules", "알림 규칙")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Label>
              {t("Match field", "조건 필드")}
              <Select value={field} onChange={(e) => setField(e.currentTarget.value)}>
                {["subject", "sender", "place", "body"].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </Select>
            </Label>
            <Label>
              {t("Match text", "조건 문자열")}
              <Input value={term} onChange={(e) => setTerm(e.currentTarget.value)} />
            </Label>
            <Label>
              {t("Classification", "분류")}
              <Select value={label} onChange={(e) => setLabel(e.currentTarget.value)}>
                {groups.map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </Select>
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
            <ul>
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
          onClick={() => void task(() => invoke("inbox_sync", { organization: org, id: s.id }))}
        >
          {t("Sync", "동기화")} · {s.name}
        </Button>
      ))}
      {sources.some((s) => s.partialSearch) && (
        <output>
          {t(
            "Some Slack searches were unavailable. Check the account’s search access and sync again.",
            "일부 Slack 검색 결과를 가져오지 못했어요. 계정 검색 권한을 확인하고 다시 동기화하세요.",
          )}
        </output>
      )}
      <Label>
        {t("Search notifications", "알림 검색")}
        <Input
          value={search}
          onChange={(e) => {
            setOffset(0);
            setSearch(e.currentTarget.value);
          }}
        />
      </Label>
      <Label>
        <Input
          type="checkbox"
          checked={unread}
          onChange={(e) => {
            setOffset(0);
            setUnread(e.currentTarget.checked);
          }}
        />
        {t("Unread only", "읽지 않은 알림만")}
      </Label>
      <Label>
        <Input
          type="checkbox"
          checked={hidden}
          onChange={(e) => {
            setOffset(0);
            setHidden(e.currentTarget.checked);
          }}
        />
        {t("Include hidden", "숨긴 알림 포함")}
      </Label>
      {error && <p role="alert">{error}</p>}
      {!notices.length && <p>{t("No matching notifications.", "조건에 맞는 알림이 없어요.")}</p>}
      {groups.map(([key, title]) => {
        const rows = notices.filter((n) => n.bucket === key);
        if (!rows.length) return null;
        return (
          <section key={key} aria-label={title}>
            <h2>{title}</h2>
            {rows.map((n) => (
              <Card key={n.id}>
                <CardHeader>
                  <CardTitle>{n.title}</CardTitle>
                  <p>{[n.sourceName, n.place, n.sender].filter(Boolean).join(" · ")}</p>
                </CardHeader>
                <CardContent>
                  <p>{n.body}</p>
                  {n.replyState && (
                    <p>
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
                      <Label>
                        {t("Reply text", "답장 내용")}
                        <Textarea
                          value={reply}
                          disabled={Boolean(draft) || busy}
                          onChange={(e) => setReply(e.currentTarget.value)}
                        />
                      </Label>
                      {draft && (
                        <p>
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
                            await invoke("inbox_reply", {
                              organization: org,
                              ticket: draft.ticket,
                            });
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
          <p>
            {language === "ko"
              ? "멘션, 메일, 댓글을 플랫폼별로 모았어요."
              : "Mentions, mail and comments by platform."}
          </p>
        </div>
        <div className="tool-controls">
          <Label>
            {language === "ko" ? "알림 조직" : "Inbox organization"}
            <Select value={org} onChange={(e) => setChosen(e.currentTarget.value)}>
              <option value="">{language === "ko" ? "조직 선택" : "Select an organization"}</option>
              {directory?.organizations.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </Label>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {org && directory && (
        <OrganizationInbox key={org} org={org} language={language} accounts={directory.accounts} />
      )}
    </section>
  );
}
