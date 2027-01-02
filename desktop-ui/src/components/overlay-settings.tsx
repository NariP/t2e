import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { type Copy, errorMessage } from "@/lib/error-text";
import { formatDate } from "@/lib/format";
import { useHostEvent } from "@/lib/host-events";
import type { OverlaySettings as Overlay, Remembered, WindowRef } from "@/lib/ipc.generated";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { Trash2, X } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const SHOWN = 20;

function windowLine(t: Text, window: WindowRef) {
  return (
    window.windowTitle ||
    t(
      "No window title · Attached when this app has one window",
      "창 제목 없음 · 이 앱의 창이 하나일 때 붙입니다",
    )
  );
}

function ListHead({
  title,
  hint,
  count,
  onClear,
  disabled,
}: {
  title: string;
  hint: string;
  count: number;
  onClear: () => void;
  disabled: boolean;
}) {
  const t = useText();
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="settings-label">
        <span className="inline-flex items-center gap-2">
          {title}
          {count > 0 && (
            <span className="settings-pill is-brand">{t("{count}", "{count}개", { count })}</span>
          )}
        </span>
        <small>{hint}</small>
      </span>
      {count > 0 && (
        <Button variant="outline" size="sm" disabled={disabled} onClick={onClear}>
          {t("Clear all", "모두 지우기")}
        </Button>
      )}
    </div>
  );
}

function ListRow({
  title,
  detail,
  meta,
  children,
}: {
  title: string;
  detail: string;
  meta?: string;
  children: ReactNode;
}) {
  return (
    <li className="flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-secondary/30 py-2 pr-2 pl-3">
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[13.5px] font-semibold">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      {meta && <span className="shrink-0 text-xs text-muted-foreground">{meta}</span>}
      {children}
    </li>
  );
}

function RememberedRow({
  item,
  disabled,
  onForget,
}: {
  item: Remembered;
  disabled: boolean;
  onForget: () => void;
}) {
  const t = useText();
  const detail = item.opensApp
    ? t("{name} · App", "{name} · 앱", { name: item.name })
    : `${item.name} · ${item.target}`;
  const date = formatDate(item.usedAt * 1000, { month: "long", day: "numeric" });
  const meta =
    item.uses === 1
      ? t("Once · {date}", "{count}번 · {date}", { count: item.uses, date })
      : t("{count} times · {date}", "{count}번 · {date}", { count: item.uses, date });
  return (
    <ListRow title={`"${item.request}"`} detail={detail} meta={meta}>
      <Button
        size="icon-sm"
        variant="ghost"
        className="settings-icon-danger"
        aria-label={t("Forget {request}", "{request} 기억 지우기", { request: item.request })}
        disabled={disabled}
        onClick={onForget}
      >
        <Trash2 />
      </Button>
    </ListRow>
  );
}

export function OverlaySettings() {
  const t = useText();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [showAll, setShowAll] = useState(false);
  const { busy, error, run } = useAction("");
  const act = (work: () => Promise<Overlay>, fallback: Copy) =>
    void run(
      async () => setOverlay(await work()),
      (cause) => errorMessage(cause, fallback),
    );
  const load = useEffectEvent(() =>
    act(() => call("overlay_settings"), {
      en: "Could not read the Tii Overlay settings.",
      ko: "티이 오버레이 설정을 읽지 못했어요.",
    }),
  );
  useEffect(() => load(), []);
  useHostEvent("t2e:overlay-settings", () => load());
  const set = (change: {
    enabled?: boolean;
    shortcut?: Overlay["settings"]["shortcut"];
    attachFrontmostWindow?: boolean;
    remember?: boolean;
    allowSecretApps?: boolean;
    allowSelf?: boolean;
  }) =>
    act(() => call("overlay_settings_set", change), {
      en: "Could not change the setting.",
      ko: "설정을 바꾸지 못했어요.",
    });
  const forgetWindow = (window: WindowRef | null) =>
    act(() => call("overlay_window_forget", { window }), {
      en: "Could not remove the chosen window.",
      ko: "선택한 창을 지우지 못했어요.",
    });
  const forgetRequest = (request: string | null) =>
    act(() => call("overlay_shortcut_forget", { request }), {
      en: "Could not clear the run list.",
      ko: "실행 목록을 지우지 못했어요.",
    });

  const settings = overlay?.settings;
  const remembered = overlay?.remembered ?? [];
  const listed = showAll ? remembered : remembered.slice(0, SHOWN);
  return (
    <section className="settings-section">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Tii Overlay", "티이 오버레이")}</h3>
          <p className="settings-hint">
            {t(
              "A small window you can open over any screen to have the Mac operated for you. Anything here can also be changed by asking in the Today chat.",
              "어느 화면에서든 띄워 맥을 대신 조작하게 하는 작은 창입니다. 여기서 바꾸는 내용은 오늘 대화에서 말로도 바꿀 수 있습니다.",
            )}
          </p>
        </div>
      </div>
      <ErrorLine>{error}</ErrorLine>
      {settings && (
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-label">
              {t("Use Tii Overlay", "티이 오버레이 사용")}
              <small>
                {t(
                  "When off, the shortcut does not open it.",
                  "끄면 단축키를 눌러도 열리지 않습니다.",
                )}
              </small>
            </span>
            <Switch
              label={t("Use Tii Overlay", "티이 오버레이 사용")}
              checked={settings.enabled}
              disabled={busy}
              onChange={(enabled) => set({ enabled })}
            />
          </div>
          <div className="settings-row">
            <span className="settings-label">{t("Shortcut to open", "여는 단축키")}</span>
            <Select
              label={t("Shortcut to open", "여는 단축키")}
              value={settings.shortcut}
              disabled={busy}
              onValueChange={(next) => {
                if (next === "Alt+Space" || next === "Alt+Shift+Space") set({ shortcut: next });
              }}
              options={[
                { value: "Alt+Space", label: "⌥ Space" },
                { value: "Alt+Shift+Space", label: "⌥ ⇧ Space" },
              ]}
            />
          </div>
          <div className="settings-row">
            <span className="settings-label">
              {t("Attach window info", "창 정보 붙이기")}
              <small>
                {t(
                  "Sends only the app name and window title with a request. What is inside the window is not sent.",
                  "요청을 보낼 때 앱 이름과 창 제목만 함께 보냅니다. 창 안의 내용은 보내지 않습니다.",
                )}
              </small>
            </span>
            <Switch
              label={t("Attach window info", "창 정보 붙이기")}
              checked={settings.attachFrontmostWindow}
              disabled={busy}
              onChange={(attachFrontmostWindow) => set({ attachFrontmostWindow })}
            />
          </div>
          <div className="flex flex-col gap-2 border-t border-border px-4 py-3.5">
            <ListHead
              title={t("Chosen windows", "선택한 창")}
              hint={t(
                "Windows chosen with the overlay's target button. When empty, every visible window is attached.",
                "오버레이의 과녁 버튼으로 선택한 창입니다. 비어 있으면 보이는 창 전체를 붙입니다.",
              )}
              count={settings.windows.length}
              disabled={busy}
              onClear={() => forgetWindow(null)}
            />
            {settings.windows.length ? (
              <ul
                className="m-0 flex list-none flex-col gap-2 p-0"
                aria-label={t("Chosen windows", "선택한 창")}
              >
                {settings.windows.map((window) => (
                  <ListRow
                    key={`${window.bundleId}\n${window.windowTitle}`}
                    title={window.appName}
                    detail={windowLine(t, window)}
                  >
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("Remove {app} from the chosen windows", "{app} 선택 지우기", {
                        app: window.appName,
                      })}
                      disabled={busy}
                      onClick={() => forgetWindow(window)}
                    >
                      <X />
                    </Button>
                  </ListRow>
                ))}
              </ul>
            ) : (
              <p className="settings-hint">
                {t(
                  "No windows chosen. Every visible window is attached for now.",
                  "선택한 창이 없어요. 지금은 보이는 창 전체를 붙입니다.",
                )}
              </p>
            )}
          </div>
          <div className="settings-row border-t border-border">
            <span className="settings-label">
              {t("Remember and open right away", "기억해서 바로 열기")}
              <small>
                {t(
                  "When you send the same request again, it opens what it opened last time without the AI. Only requests that open files, folders or apps are remembered.",
                  "같은 요청을 다시 보내면 AI를 거치지 않고 지난번에 연 것을 바로 엽니다. 파일·폴더·앱을 여는 요청만 기억합니다.",
                )}
              </small>
            </span>
            <Switch
              label={t("Remember and open right away", "기억해서 바로 열기")}
              checked={settings.remember}
              disabled={busy}
              onChange={(remember) => set({ remember })}
            />
          </div>
          <div className="flex flex-col gap-2 border-t border-border px-4 py-3.5">
            <ListHead
              title={t("Run list", "실행 목록")}
              hint={t(
                "Remove a line and the AI handles that request again next time.",
                "줄을 지우면 그 요청은 다음에 다시 AI가 처리합니다.",
              )}
              count={remembered.length}
              disabled={busy}
              onClear={() => forgetRequest(null)}
            />
            {remembered.length ? (
              <ul
                className="m-0 flex list-none flex-col gap-2 p-0"
                aria-label={t("Run list", "실행 목록")}
              >
                {listed.map((item) => (
                  <RememberedRow
                    key={item.request}
                    item={item}
                    disabled={busy}
                    onForget={() => forgetRequest(item.request)}
                  />
                ))}
              </ul>
            ) : (
              <p className="settings-hint">
                {t("No remembered requests yet.", "아직 기억한 요청이 없어요.")}
              </p>
            )}
            {remembered.length > SHOWN && !showAll && (
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => setShowAll(true)}
              >
                {t("Show {count} more", "{count}개 더 보기", { count: remembered.length - SHOWN })}
              </Button>
            )}
          </div>
          <div className="settings-row border-t border-border">
            <span className="settings-label">
              {t("Allow operating Keychain and password apps", "키체인·암호 앱 조작 허용")}
              <small>
                {t(
                  "When on, the AI can read these apps' screens, and passwords it reads go to the AI service and stay in the chat. When off, only these apps are left alone.",
                  "켜면 AI가 이 앱들의 화면을 읽을 수 있고, 읽은 비밀번호가 AI 서비스로 전달되고 대화에 남습니다. 꺼 두면 이 앱들만 조작하지 않습니다.",
                )}
              </small>
            </span>
            <Switch
              label={t("Allow operating Keychain and password apps", "키체인·암호 앱 조작 허용")}
              checked={settings.allowSecretApps}
              disabled={busy}
              onChange={(allowSecretApps) => set({ allowSecretApps })}
            />
          </div>
          <div className="settings-row">
            <span className="settings-label">
              {t("Allow operating T2E itself", "티투이 자신 조작 허용")}
              <small>
                {t(
                  "Turn this on only when testing T2E. When on, the AI can also press this app's windows and confirm buttons. Other builds of T2E can be operated even when this is off.",
                  "티투이를 테스트할 때만 켜세요. 켜면 AI가 이 앱의 창과 확인 버튼도 누를 수 있습니다. 다른 빌드의 티투이는 꺼 둔 상태에서도 조작할 수 있습니다.",
                )}
              </small>
            </span>
            <Switch
              label={t("Allow operating T2E itself", "티투이 자신 조작 허용")}
              checked={settings.allowSelf}
              disabled={busy}
              onChange={(allowSelf) => set({ allowSelf })}
            />
          </div>
        </div>
      )}
    </section>
  );
}
