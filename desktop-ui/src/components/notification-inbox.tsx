import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { perWorkspace, useWorkspaceSelect } from "@/lib/bots";
import { displayLanguage, errorMessage, watchDisplayLanguage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { type Notice, useInbox } from "@/lib/inbox-store";
import { OrganizationName } from "@/lib/orgs";
import { useState, useSyncExternalStore } from "react";
import { Collector } from "../features/inbox/Collector";
import { Sources } from "../features/inbox/InboxPanel";
import { useDirectory } from "../features/organizations/store";
import { GoogleConnect } from "./google-connect";
import { TelegramConnect } from "./telegram-connect";
import { NoticeGroups } from "./today-notices";
export { useInbox } from "@/lib/inbox-store";
export type { NotificationSource, InboxState } from "@/lib/inbox-store";
import { type Approval, call, nativeWorkspace } from "@/lib/workspace";
import { workspaceStore } from "@/lib/workspace-store";
import { Bell, RefreshCw, Settings2 } from "lucide-react";
import { LoginCodeCard } from "./chat-blocks/login-code";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import "./notifications.css";
const serviceNames = (t: Text): Record<string, string> => ({
  slack: "Slack",
  gmail: "Gmail",
  notion: "Notion",
  figma: "Figma",
  telegram: "Telegram",
  "google-calendar": t("Calendar", "캘린더"),
});
const noticeCount = (t: Text, count: number) =>
  count === 1 ? t("1 notification", "1개") : t("{count} notifications", "{count}개", { count });
function resolveSettingsOrg(org: string, picked: string, organizations: { id: string }[]): string {
  if (org !== "all") return org;
  if (organizations.some((item) => item.id === picked)) return picked;
  return organizations[0]?.id ?? "";
}

const lowPriorityMail = (n: Notice) =>
  n.service === "gmail" && ["promotion", "spam"].includes(n.classification?.label || "");
function matchesFilter(n: Notice, filter: string) {
  if (filter === "archived") return n.archived;
  if (n.archived) return false;
  if (filter === "noise") return lowPriorityMail(n);
  if (filter === "unread") return !n.read && !lowPriorityMail(n);
  if (filter === "important") return n.important;
  return true;
}

function getVisibleNotices(items: Notice[], filter: string, service: string, search: string) {
  const query = search.trim().toLowerCase();
  return items.filter((n) => {
    if (service !== "all" && n.service !== service) return false;
    if (!matchesFilter(n, filter)) return false;
    if (!query) return true;
    return [n.title, n.body, n.context?.sender, n.context?.location]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });
}
type SecretCard = { sessionId: string; org?: string; approval: Approval };
const secretCards = perWorkspace((data): SecretCard[] =>
  data.sessions.flatMap((s) =>
    s.approvals
      .filter((a) => a.kind === "loginCode")
      .map((approval) => ({
        sessionId: s.id,
        org: data.projects.find((p) => p.id === s.projectId)?.org,
        approval,
      })),
  ),
);
function sameCards(a: SecretCard[], b: SecretCard[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}
export function NotificationInbox({
  org,
  onVault,
  remote = false,
  refreshWorkspace,
  readOnly = false,
}: {
  refreshWorkspace?: () => Promise<unknown>;
  org: string;
  onVault?: () => void;
  remote?: boolean;
  readOnly?: boolean;
}) {
  const t = useText();
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  const names = serviceNames(t);
  const cards = useWorkspaceSelect(secretCards, sameCards).filter(
    (card) => org === "all" || card.org === org,
  );
  const { state, error, refresh } = useInbox(org);
  const [service, setService] = useState("all");
  const [filter, setFilter] = useState("unread");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [settings, setSettings] = useState(false);
  const { directory } = useDirectory();
  const [settingsOrg, setSettingsOrg] = useState("");
  const organizations = directory?.organizations ?? [];
  const activeSettingsOrg = resolveSettingsOrg(org, settingsOrg, organizations);
  const showPicker = org === "all" && organizations.length > 0;
  const [connectorsVersion, setConnectorsVersion] = useState(0);
  function handleConnected() {
    setConnectorsVersion((version) => version + 1);
    void refresh();
  }
  const orgSources = state.sources.filter((source) => source.org === activeSettingsOrg);
  const hasOrgSources = orgSources.length > 0;
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setMessage("");
    await attempt(
      async () => {
        await action();
        await refresh();
      },
      (e) => {
        setMessage(
          errorMessage(e, {
            en: "Could not finish the notification action.",
            ko: "알림 작업을 마치지 못했어요.",
          }),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }
  const rows = getVisibleNotices(state.items, filter, service, search);
  const canSync = !busy && nativeWorkspace && state.sources.some((s) => s.enabled);
  return (
    <section className="notification-inbox tool-pane">
      {cards.map(({ sessionId, approval }) => (
        <LoginCodeCard
          key={approval.id}
          approval={approval}
          disabled={readOnly}
          onAnswer={async (allow, answers) => {
            await call("answer_work", { sessionId, approvalId: approval.id, allow, answers });
            if (refreshWorkspace) await refreshWorkspace();
            else await workspaceStore.refresh();
          }}
        />
      ))}
      <div className="inbox-heading">
        <div>
          <h2>{t("Inbox", "알림함")}</h2>
          <p>
            {t(
              "Mentions, mail and comments, gathered by platform.",
              "멘션, 메일, 댓글을 플랫폼별로 모았어요.",
            )}
          </p>
        </div>
        <div className="tool-controls">
          {!remote && (
            <Button variant="outline" onClick={() => setSettings(!settings)}>
              <Settings2 size={16} />
              {t("Collection settings", "수집 설정")}
            </Button>
          )}
          {!remote && (
            <Button
              disabled={!canSync}
              onClick={() =>
                void act(async () => {
                  for (const source of state.sources.filter((s) => s.enabled))
                    await call("inbox_sync", { organization: source.org, id: source.id });
                })
              }
            >
              <RefreshCw size={16} />
              {busy ? t("Collecting…", "수집 중") : t("Collect now", "지금 수집")}
            </Button>
          )}
        </div>
      </div>
      <div className="tool-controls">
        <Select
          label={t("Notification service", "알림 서비스")}
          value={service}
          onValueChange={setService}
          options={[
            { value: "all", label: t("All services", "모든 서비스") },
            ...Object.entries(names).map(([value, label]) => ({ value, label })),
          ]}
        />
        <Select
          label={t("Notification view", "알림 보기")}
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "unread", label: t("Unread", "읽지 않음") },
            { value: "important", label: t("Important", "중요") },
            { value: "noise", label: t("Ads & spam", "광고·스팸") },
            { value: "all", label: t("All notifications", "전체 알림") },
            { value: "archived", label: t("Archive", "보관함") },
          ]}
        />
        <Input
          aria-label={t("Search notifications", "알림 검색")}
          placeholder={t("Search notifications", "알림 검색")}
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
        <span>{noticeCount(t, rows.length)}</span>
      </div>
      {(error || message) && <ErrorLine>{message || error}</ErrorLine>}
      {!remote && settings && (
        <div className="inbox-settings">
          <h3>{t("Collection accounts", "수집 계정")}</h3>
          {showPicker && (
            <Select
              label={t("Organization to set up", "설정할 조직")}
              value={activeSettingsOrg}
              onValueChange={setSettingsOrg}
              options={organizations.map(({ id, name }) => ({ value: id, label: name }))}
            />
          )}
          {!activeSettingsOrg && (
            <p>
              {t(
                "No organization to connect. Add an organization first.",
                "연결할 조직이 없어요. 먼저 조직을 추가해 주세요.",
              )}
            </p>
          )}
          {activeSettingsOrg && (
            <div className="flex flex-wrap items-start gap-2">
              <GoogleConnect org={activeSettingsOrg} onConnected={handleConnected} />
              <GoogleConnect
                org={activeSettingsOrg}
                service="google-calendar"
                onConnected={handleConnected}
              />
              <TelegramConnect org={activeSettingsOrg} onConnected={handleConnected} />
            </div>
          )}
          {hasOrgSources && (
            <Collector
              key={`collector-${activeSettingsOrg}`}
              org={activeSettingsOrg}
              language={language}
            />
          )}
          {state.collector && (
            <output>
              {t(
                "Background collector checked: {time} · Active accounts: {count}",
                "백그라운드 수집기 확인: {time} · 활성 계정 {count}개",
                {
                  time: formatDateTime(state.collector.checkedAt),
                  count: state.collector.enabledSources,
                },
              )}
              {state.collector.errors > 0 &&
                t(" · Connections to check: {count}", " · 연결 확인 필요 {count}개", {
                  count: state.collector.errors,
                })}
            </output>
          )}
          <p>
            {t(
              "While you're signed in to the Mac, it collects every 3 minutes even when the app is fully closed. It pauses while the Mac is off or asleep. You can add several accounts for the same service. Read and archive apply only inside T2E.",
              "Mac에 로그인되어 있으면 앱을 완전히 종료해도 3분 간격으로 수집해요. Mac 전원이 꺼져 있거나 잠자기 중이면 수집을 쉬어요. 같은 서비스의 계정도 여러 개 추가할 수 있어요. 읽음·보관은 T2E 안에서만 적용됩니다.",
            )}
          </p>
          <p>
            {t(
              "For today in Seoul, Slack collects the latest 100 mentions and 100 direct messages. Gmail collects the latest 100 emails excluding promotions and social messages. Notion collects today's unresolved comments from up to 1,000 comments on specified pages and blocks. Figma collects today's comments on specified files. Calendar collects today's events from selected subscriptions.",
              "서울 시간 기준 오늘의 Slack 멘션·DM은 종류별 최신 100건, Gmail은 광고·소셜을 제외한 최신 100건을 가져옵니다. Notion은 지정 페이지·블록의 미해결 댓글(최대 1,000건 중 오늘 작성분), Figma는 지정 파일의 오늘 댓글을 가져옵니다. 캘린더는 구독 목록 중 선택된 캘린더의 오늘 일정을 모읍니다.",
            )}
          </p>
          {orgSources.map((s) => (
            <article className="tool-card" key={s.id}>
              <strong>
                {s.label} · {names[s.service]}
              </strong>
              <span>
                {" "}
                · <OrganizationName id={s.org} />
              </span>
              <p>
                {s.lastChecked
                  ? t("Last checked {time}", "마지막 확인 {time}", {
                      time: formatDateTime(s.lastChecked),
                    })
                  : t("Not collected yet", "아직 수집하지 않았어요")}
              </p>
              {s.error && (
                <ErrorLine>
                  {errorMessage(s.error, {
                    en: "Could not fetch notifications.",
                    ko: "알림을 가져오지 못했어요.",
                  })}
                </ErrorLine>
              )}
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void act(() => call("inbox_save", { source: { ...s, enabled: !s.enabled } }))
                }
              >
                {s.enabled
                  ? t("Turn off collection", "수집 끄기")
                  : t("Turn on collection", "수집 켜기")}
              </Button>{" "}
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      t(
                        "Remove this collection setting and the notifications saved in T2E? The original service isn't changed.",
                        "이 수집 설정과 T2E에 저장된 알림을 제거할까요? 원본 서비스는 변경하지 않습니다.",
                      ),
                    )
                  )
                    void act(() => call("inbox_remove", { org: s.org, id: s.id }));
                }}
              >
                {t("Remove setting", "설정 제거")}
              </Button>
            </article>
          ))}
          {directory && activeSettingsOrg && (
            <Sources
              key={activeSettingsOrg}
              org={activeSettingsOrg}
              language={language}
              accounts={directory.accounts}
              refreshKey={connectorsVersion}
              onVault={onVault}
              onDone={() => void refresh()}
            />
          )}
          <details>
            <summary>
              {t("Permissions needed to connect accounts", "계정 연결에 필요한 권한")}
            </summary>
            <p>
              {t(
                "Save API keys in Accounts & vault. Slack requires a user token with search:read. Figma requires a personal token with file_comments:read. Notion needs permission to read comments and a connection to the page. For Gmail, save a gmail.readonly OAuth access token or a JSON file with client_id, client_secret and refresh_token for automatic renewal.",
                "계정·금고에서 API 키 방식으로 저장해 주세요. Slack: search:read 사용자 토큰. Figma: file_comments:read 권한의 개인 토큰. Notion: 댓글 읽기 권한과 해당 페이지 연결. Gmail: gmail.readonly OAuth 액세스 토큰 또는 client_id, client_secret, refresh_token을 가진 JSON을 저장하면 자동 갱신합니다.",
              )}
            </p>
            <p>
              {t(
                "Signing in through the browser alone doesn't grant API collection access.",
                "브라우저 로그인만으로 API 수집 권한이 생기지는 않아요.",
              )}
            </p>
          </details>
          {onVault && (
            <Button variant="outline" onClick={onVault}>
              {t("Open Accounts & Vault", "계정·금고 열기")}
            </Button>
          )}
        </div>
      )}
      {!rows.length && (
        <div className="inbox-empty">
          <Bell size={28} />
          <h3>
            {state.sources.length
              ? t("No notifications match these filters", "선택한 조건의 알림이 없어요")
              : t("No collection accounts yet", "아직 수집 계정이 없어요")}
          </h3>
          <p>
            {state.sources.length
              ? t(
                  "Check the collection status and view filters.",
                  "수집 상태와 보기 조건을 확인해 주세요.",
                )
              : t(
                  "Connect an account in collection settings.",
                  "수집 설정에서 계정을 연결해 주세요.",
                )}
          </p>
        </div>
      )}
      <div className="inbox-list">
        <NoticeGroups notices={rows} readOnly={readOnly} showOriginalLabel />
      </div>
    </section>
  );
}
