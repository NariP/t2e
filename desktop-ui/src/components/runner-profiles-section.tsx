import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { appToast, clearFailure, notifyFailure } from "@/components/ui/toast";
import { guide } from "@/features/onboarding/bridge";
import { useText } from "@/features/organizations/language";
import { useDirectory } from "@/features/organizations/store";
import { attempt } from "@/lib/attempt";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { type Provider, providerName } from "@/lib/providers";
import {
  type RunnerProfile,
  activateRunnerProfile,
  createRunnerProfile,
  deleteRunnerProfile,
  displayProfileMeta,
  filterVisibleProfiles,
  logoutRunnerProfile,
  startProfileLogin,
  updateRunnerProfile,
  useRunnerProfiles,
} from "@/lib/runner-profiles";
import { isTauri } from "@tauri-apps/api/core";
import { Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { type ActiveLogin, RunnerProfileLoginCard } from "./runner-profile-login";
function orgOptions(orgs: { id: string; name: string }[]) {
  return [
    { value: "", label: "조직 표시 없음" },
    ...orgs.map((o) => ({ value: o.id, label: o.name })),
  ];
}
export function RunnerProfilesSection({ provider }: { provider: Provider }) {
  const t = useText();
  const { status, refresh } = useRunnerProfiles();
  const hide = useHide();
  const { directory } = useDirectory();
  const orgs = (directory?.organizations ?? []).filter((o) => !hidesOrg(hide, o.id));
  const state = status?.providers?.[provider] ?? null;

  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newOrg, setNewOrg] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editOrg, setEditOrg] = useState("");
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState<ActiveLogin | null>(null);
  const [code, setCode] = useState("");
  const loginRef = useRef<ActiveLogin | null>(null);
  async function loginSucceeded(label?: string) {
    loginRef.current = null;
    setLogin(null);
    setCode("");
    clearFailure(`runner-login-${provider}`);
    await refresh();
    appToast.success(
      label
        ? `'${label}' 프로필을 연결했어요.`
        : `${providerName(provider, true)} 프로필 로그인을 완료했어요.`,
    );
    await attempt(
      async () => {
        if (!(await guide.load()).runner) await guide.recordRunner(provider);
      },
      (cause) => notifyFailure("guide-runner", cause, "연결 가이드에 AI를 저장하지 못했어요."),
    );
  }

  useHostEvent("t2e:onboarding-login", (payload) => {
    if (!payload || payload.runner !== provider) return;
    if (!loginRef.current || loginRef.current.id !== payload.id) return;
    if (payload.state === "succeeded") return void loginSucceeded();
    if (payload.state === "cancelled" || payload.state === "failed") {
      loginRef.current = null;
      setLogin(null);
      setCode("");
      if (payload.state === "failed") {
        notifyFailure(
          `runner-login-${provider}`,
          payload.message || "로그인을 완료하지 못했어요.",
          "AI 프로필 로그인에 실패했어요.",
        );
      }
      return;
    }
    const next: ActiveLogin = {
      id: payload.id,
      profileId: loginRef.current.profileId,
      state: payload.state,
      url: payload.url ?? loginRef.current.url,
    };
    loginRef.current = next;
    setLogin(next);
  });

  if (!isTauri()) return null;
  if (!state)
    return (
      <output className="settings-hint flex min-h-[112px] items-center p-4" aria-busy="true">
        프로필을 불러오는 중…
      </output>
    );

  const safeUrl = login?.url && /^https?:\/\//i.test(login.url) ? login.url : undefined;
  const orgLabel = (id: string | null) => (id ? (orgs.find((o) => o.id === id)?.name ?? id) : null);
  const visibleProfiles = filterVisibleProfiles(state.profiles, hide);
  async function runBusy(failureId: string, fallback: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    clearFailure(failureId);
    await attempt(
      work,
      async (cause) => {
        notifyFailure(failureId, cause, fallback);
      },
      async () => {
        setBusy(false);
      },
    );
  }

  async function handleCreate() {
    const label = newLabel.trim();
    if (!label) return;
    await runBusy("runner-profile-create", "프로필을 추가하지 못했어요.", async () => {
      const created = await createRunnerProfile({
        runner: provider,
        label,
        orgId: newOrg || null,
        activate: false,
      });
      setNewLabel("");
      setNewOrg("");
      setAdding(false);
      await refresh();
      appToast.success(`'${created.label}' 프로필을 추가했어요.`);
    });
  }
  async function handleActivate(profile: RunnerProfile) {
    await runBusy("runner-profile-activate", "프로필을 전환하지 못했어요.", async () => {
      const next = await activateRunnerProfile({ runner: provider, profileId: profile.id });
      await refresh();
      appToast.success(`${providerName(provider, true)} 프로필을 '${next.label}'로 전환했어요.`);
    });
  }

  async function handleRename(profile: RunnerProfile) {
    const label = editLabel.trim();
    if (!label) return;
    await runBusy("runner-profile-update", "프로필 이름을 바꾸지 못했어요.", async () => {
      await updateRunnerProfile({
        profileId: profile.id,
        label,
        orgId: editOrg || null,
      });
      setEditingId(null);
      await refresh();
      appToast.success("프로필 정보를 저장했어요.");
    });
  }

  async function handleLogout(profile: RunnerProfile) {
    await runBusy("runner-profile-logout", "프로필을 로그아웃하지 못했어요.", async () => {
      await logoutRunnerProfile(profile.id);
      await refresh();
      appToast.info(`'${profile.label}' 프로필에서 로그아웃했어요.`);
    });
  }

  async function handleDelete(profile: RunnerProfile) {
    await runBusy("runner-profile-delete", "프로필을 삭제하지 못했어요.", async () => {
      await deleteRunnerProfile(profile.id);
      await refresh();
      appToast.info(`'${profile.label}' 프로필을 삭제했어요.`);
    });
  }

  async function handleLogin(profile: RunnerProfile) {
    if (login) return;
    await runBusy(`runner-login-${provider}`, "프로필 로그인을 시작하지 못했어요.", async () => {
      setCode("");
      const started = await startProfileLogin({ runner: provider, profileId: profile.id });
      if (started.state === "succeeded" || !started.id) return loginSucceeded(profile.label);
      const active = { id: started.id, profileId: profile.id, state: started.state };
      loginRef.current = active;
      setLogin(active);
    });
  }

  return (
    <div className="divide-y divide-border">
      <div className="settings-row">
        <span className="settings-label">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>격리 프로필</span>
            <span className="settings-pill is-brand">
              {providerName(provider, true)} · {visibleProfiles.length}개
            </span>
          </span>
          <small>외부 터미널 로그인과 분리된 전용 인증 홈을 사용합니다.</small>
        </span>
        {!adding && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => setAdding(true)}
          >
            + 프로필 추가
          </Button>
        )}
      </div>

      {!state.installed && (
        <div className="settings-row">
          <p className="settings-hint">
            이 Mac에서 {providerName(provider, true)} CLI를 찾지 못했어요. CLI 설치 후 로그인할 수
            있어요.
          </p>
        </div>
      )}

      {visibleProfiles.length > 0 && (
        <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
          {visibleProfiles.map((profile) => {
            const isEditing = editingId === profile.id;
            const shown = displayProfileMeta(profile, hide, t);
            const orgName = orgLabel(shown.orgId);
            return (
              <li
                key={profile.id}
                className={`runner-profile-row settings-row${profile.isActive ? " is-active" : ""}`}
              >
                {isEditing ? (
                  <form
                    className="runner-profile-edit"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleRename(profile);
                    }}
                  >
                    <Input
                      aria-label="프로필 이름"
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      placeholder="프로필 이름"
                    />
                    {orgs.length > 0 && (
                      <Select
                        label="조직 표시"
                        value={editOrg}
                        onValueChange={setEditOrg}
                        options={orgOptions(orgs)}
                      />
                    )}
                    <Button type="submit" size="xs" disabled={busy || !editLabel.trim()}>
                      저장
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setEditingId(null)}
                    >
                      취소
                    </Button>
                  </form>
                ) : (
                  <>
                    <div className="runner-profile-info">
                      <div className="runner-profile-name-line">
                        <strong>{shown.label}</strong>
                        {profile.isActive && <span className="settings-pill is-ok">사용 중</span>}
                        {orgName && <Badge variant="outline">{orgName}</Badge>}
                        {!profile.connected && <span className="settings-pill">로그인 필요</span>}
                      </div>
                      <span className="runner-profile-hint">
                        {profile.connected
                          ? `로그인됨 · ${shown.accountHint || "전용 인증 홈 사용 중"}`
                          : shown.accountHint || "외부 터미널과 분리된 독립 프로필"}
                      </span>
                    </div>
                    <div className="runner-profile-actions">
                      {!profile.isActive && (
                        <Button
                          type="button"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleActivate(profile)}
                        >
                          전환
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy || !!login || !state.installed}
                        onClick={() => void handleLogin(profile)}
                      >
                        {profile.connected ? "다시 로그인" : "로그인"}
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setEditingId(profile.id);
                          setEditLabel(profile.label);
                          setEditOrg(profile.orgId ?? "");
                        }}
                      >
                        편집
                      </Button>
                      {profile.connected && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void handleLogout(profile)}
                        >
                          로그아웃
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="settings-icon-danger"
                        disabled={busy}
                        aria-label={`${shown.label} 삭제`}
                        title="프로필 삭제"
                        onClick={() => void handleDelete(profile)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {login && (
        <RunnerProfileLoginCard
          provider={provider}
          login={login}
          code={code}
          safeUrl={safeUrl}
          setCode={setCode}
          onCancel={() => {
            loginRef.current = null;
            setLogin(null);
            setCode("");
          }}
        />
      )}

      {adding && (
        <form
          className="runner-profile-add-form px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
        >
          <Input
            aria-label="새 프로필 이름"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="새 프로필 이름 (예: 회사)"
          />
          {orgs.length > 0 && (
            <Select
              label="조직 표시"
              value={newOrg}
              onValueChange={setNewOrg}
              options={orgOptions(orgs)}
            />
          )}
          <Button type="submit" size="xs" disabled={busy || !newLabel.trim()}>
            추가
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              setAdding(false);
              setNewLabel("");
              setNewOrg("");
            }}
          >
            취소
          </Button>
        </form>
      )}
    </div>
  );
}
