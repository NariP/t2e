import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { appToast, clearFailure, notifyFailure } from "@/components/ui/toast";
import { guide } from "@/features/onboarding/bridge";
import { useText } from "@/features/organizations/language";
import { useDirectory } from "@/features/organizations/store";
import { attempt } from "@/lib/attempt";
import type { Copy } from "@/lib/error-text";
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
import { orgOptions, profileFailed } from "./runner-profiles-text";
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
        ? t("Connected the '{label}' profile.", "'{label}' 프로필을 연결했어요.", { label })
        : t(
            "Finished signing in to the {runner} profile.",
            "{runner} 프로필 로그인을 완료했어요.",
            {
              runner: providerName(provider, true),
            },
          ),
    );
    await attempt(
      async () => {
        if (!(await guide.load()).runner) await guide.recordRunner(provider);
      },
      (cause) =>
        notifyFailure("guide-runner", cause, {
          en: "Could not save the AI to the connection guide.",
          ko: "연결 가이드에 AI를 저장하지 못했어요.",
        }),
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
          payload.message || t("Could not finish signing in.", "로그인을 완료하지 못했어요."),
          { en: "Signing in to the AI profile failed.", ko: "AI 프로필 로그인에 실패했어요." },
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
        {t("Loading profiles…", "프로필을 불러오는 중…")}
      </output>
    );

  const safeUrl = login?.url && /^https?:\/\//i.test(login.url) ? login.url : undefined;
  const orgLabel = (id: string | null) => (id ? (orgs.find((o) => o.id === id)?.name ?? id) : null);
  const visibleProfiles = filterVisibleProfiles(state.profiles, hide);
  async function runBusy(failureId: string, fallback: Copy, work: () => Promise<void>) {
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
    await runBusy("runner-profile-create", profileFailed.create, async () => {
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
      appToast.success(
        t("Added the '{label}' profile.", "'{label}' 프로필을 추가했어요.", {
          label: created.label,
        }),
      );
    });
  }
  async function handleActivate(profile: RunnerProfile) {
    await runBusy("runner-profile-activate", profileFailed.activate, async () => {
      const next = await activateRunnerProfile({ runner: provider, profileId: profile.id });
      await refresh();
      appToast.success(
        t(
          "Switched the {runner} profile to '{label}'.",
          "{runner} 프로필을 '{label}'로 전환했어요.",
          {
            runner: providerName(provider, true),
            label: next.label,
          },
        ),
      );
    });
  }

  async function handleRename(profile: RunnerProfile) {
    const label = editLabel.trim();
    if (!label) return;
    await runBusy("runner-profile-update", profileFailed.rename, async () => {
      await updateRunnerProfile({
        profileId: profile.id,
        label,
        orgId: editOrg || null,
      });
      setEditingId(null);
      await refresh();
      appToast.success(t("Saved the profile.", "프로필 정보를 저장했어요."));
    });
  }

  async function handleLogout(profile: RunnerProfile) {
    await runBusy("runner-profile-logout", profileFailed.logout, async () => {
      await logoutRunnerProfile(profile.id);
      await refresh();
      appToast.info(
        t("Signed out of the '{label}' profile.", "'{label}' 프로필에서 로그아웃했어요.", {
          label: profile.label,
        }),
      );
    });
  }

  async function handleDelete(profile: RunnerProfile) {
    await runBusy("runner-profile-delete", profileFailed.remove, async () => {
      await deleteRunnerProfile(profile.id);
      await refresh();
      appToast.info(
        t("Deleted the '{label}' profile.", "'{label}' 프로필을 삭제했어요.", {
          label: profile.label,
        }),
      );
    });
  }

  async function handleLogin(profile: RunnerProfile) {
    if (login) return;
    await runBusy(`runner-login-${provider}`, profileFailed.login, async () => {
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
            <span>{t("Isolated profiles", "격리 프로필")}</span>
            <span className="settings-pill is-brand">
              {t("{runner} · {count}", "{runner} · {count}개", {
                runner: providerName(provider, true),
                count: visibleProfiles.length,
              })}
            </span>
          </span>
          <small>
            {t(
              "Uses its own sign-in home, separate from terminal sign-ins.",
              "외부 터미널 로그인과 분리된 전용 인증 홈을 사용합니다.",
            )}
          </small>
        </span>
        {!adding && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => setAdding(true)}
          >
            {t("+ Add profile", "+ 프로필 추가")}
          </Button>
        )}
      </div>

      {!state.installed && (
        <div className="settings-row">
          <p className="settings-hint">
            {t(
              "Could not find the {runner} CLI on this Mac. Install the CLI to sign in.",
              "이 Mac에서 {runner} CLI를 찾지 못했어요. CLI 설치 후 로그인할 수 있어요.",
              { runner: providerName(provider, true) },
            )}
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
                      aria-label={t("Profile name", "프로필 이름")}
                      value={editLabel}
                      onChange={(e) => setEditLabel(e.target.value)}
                      placeholder={t("Profile name", "프로필 이름")}
                    />
                    {orgs.length > 0 && (
                      <Select
                        label={t("Organization shown", "조직 표시")}
                        value={editOrg}
                        onValueChange={setEditOrg}
                        options={orgOptions(t, orgs)}
                      />
                    )}
                    <Button type="submit" size="xs" disabled={busy || !editLabel.trim()}>
                      {t("Save", "저장")}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setEditingId(null)}
                    >
                      {t("Cancel", "취소")}
                    </Button>
                  </form>
                ) : (
                  <>
                    <div className="runner-profile-info">
                      <div className="runner-profile-name-line">
                        <strong>{shown.label}</strong>
                        {profile.isActive && (
                          <span className="settings-pill is-ok">{t("In use", "사용 중")}</span>
                        )}
                        {orgName && <Badge variant="outline">{orgName}</Badge>}
                        {!profile.connected && (
                          <span className="settings-pill">
                            {t("Sign-in needed", "로그인 필요")}
                          </span>
                        )}
                      </div>
                      <span className="runner-profile-hint">
                        {profile.connected
                          ? t("Signed in · {hint}", "로그인됨 · {hint}", {
                              hint:
                                shown.accountHint ||
                                t("Using its own sign-in home", "전용 인증 홈 사용 중"),
                            })
                          : shown.accountHint ||
                            t(
                              "Separate profile, apart from the terminal",
                              "외부 터미널과 분리된 독립 프로필",
                            )}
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
                          {t("Switch", "전환")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={busy || !!login || !state.installed}
                        onClick={() => void handleLogin(profile)}
                      >
                        {profile.connected
                          ? t("Sign in again", "다시 로그인")
                          : t("Sign in", "로그인")}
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
                        {t("Edit", "편집")}
                      </Button>
                      {profile.connected && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void handleLogout(profile)}
                        >
                          {t("Sign out", "로그아웃")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="settings-icon-danger"
                        disabled={busy}
                        aria-label={t("Delete {name}", "{name} 삭제", { name: shown.label })}
                        title={t("Delete profile", "프로필 삭제")}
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
            aria-label={t("New profile name", "새 프로필 이름")}
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder={t("New profile name (e.g. Work)", "새 프로필 이름 (예: 회사)")}
          />
          {orgs.length > 0 && (
            <Select
              label={t("Organization shown", "조직 표시")}
              value={newOrg}
              onValueChange={setNewOrg}
              options={orgOptions(t, orgs)}
            />
          )}
          <Button type="submit" size="xs" disabled={busy || !newLabel.trim()}>
            {t("Add", "추가")}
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
            {t("Cancel", "취소")}
          </Button>
        </form>
      )}
    </div>
  );
}
