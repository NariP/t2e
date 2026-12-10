import { invoke } from "@tauri-apps/api/core";
import { type FormEvent, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { addGitProfile, bindGitProfile, isGitService, routeGitProfile } from "./git-policy";
import { useText } from "./language";
import type { Directory } from "./policy";
import { readDirectory, updateDirectory } from "./store";

export default function GitProfiles({ directory }: { directory: Directory }) {
  const t = useText();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [account, setAccount] = useState("");
  const [remote, setRemote] = useState("");
  const [cloneAuthor, setCloneAuthor] = useState("");
  const [repo, setRepo] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const org = directory.current;
  const options = directory.git?.profiles.filter((p) => p.org === org) ?? [];
  const preferred = org ? routeGitProfile(directory, org, null) : null;
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        setMessage(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!org) return;
    void run(async () => {
      await updateDirectory((s) =>
        addGitProfile(s, {
          id: crypto.randomUUID(),
          org,
          name,
          email,
          account: account || undefined,
        }),
      );
      setName("");
      setEmail("");
      setAccount("");
      setMessage(t("Git profile saved", "Git 프로필을 저장했어요"));
    });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Git profiles", "Git 프로필")}</CardTitle>
      </CardHeader>
      <CardContent>
        {!org ? (
          <p>
            {t(
              "Choose a working organization to manage Git authors.",
              "Git 작성자를 관리할 작업 조직을 선택하세요.",
            )}
          </p>
        ) : (
          <>
            <form onSubmit={save}>
              <Label>
                {t("Git author name", "Git 작성자 이름")}{" "}
                <Input value={name} required onChange={(e) => setName(e.target.value)} />
              </Label>
              <Label>
                {t("Git author email", "Git 작성자 이메일")}{" "}
                <Input
                  value={email}
                  type="email"
                  required
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Label>
              <Label>
                {t("HTTPS Git account", "HTTPS Git 계정")}
                <Select value={account} onChange={(e) => setAccount(e.target.value)}>
                  <option value="">{t("Local author only", "로컬 작성자만")}</option>
                  {directory.accounts
                    .filter(
                      (a) =>
                        !a.archived &&
                        !a.needsReconnect &&
                        a.scope.includes(org) &&
                        isGitService(a.service),
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.service} · {a.label}
                      </option>
                    ))}
                </Select>
              </Label>
              <Button type="submit" disabled={busy}>
                {t("Add Git profile", "Git 프로필 추가")}
              </Button>
            </form>
            {options.length > 0 && (
              <>
                <Label>
                  {t("Default Git author", "기본 Git 작성자")}{" "}
                  <Select
                    value={preferred?.id ?? ""}
                    onChange={(e) => {
                      const id = e.target.value;
                      void run(async () => {
                        await updateDirectory((s) => bindGitProfile(s, org, null, id));
                      });
                    }}
                  >
                    <option value="" disabled>
                      {t("Choose a profile", "프로필 선택")}
                    </option>
                    {options.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} &lt;{p.email}&gt;
                      </option>
                    ))}
                  </Select>
                </Label>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const folder = await invoke<string | null>("choose_git_repository");
                      if (folder) {
                        setRepo(folder);
                        setChoice(
                          directory.git?.bindings.find(
                            (b) => b.org === org && b.repository === folder,
                          )?.profile ?? "",
                        );
                      }
                    })
                  }
                >
                  {t("Choose Git repository", "Git 저장소 선택")}
                </Button>
                {options.some((p) => p.account) && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(async () => {
                        const id = cloneAuthor || preferred?.id;
                        if (!id)
                          throw new Error(t("Choose a Git profile.", "Git 프로필을 선택하세요."));
                        const path = await invoke<string | null>("clone_git_repository", {
                          organization: org,
                          profile: id,
                          url: remote,
                        });
                        if (!path) return;
                        await updateDirectory((s) => bindGitProfile(s, org, path, id));
                        setMessage(path);
                      });
                    }}
                  >
                    <Label>
                      {t("Repository HTTPS URL", "저장소 HTTPS 주소")}{" "}
                      <Input
                        type="url"
                        required
                        value={remote}
                        onChange={(e) => setRemote(e.target.value)}
                      />
                    </Label>
                    <Label>
                      {t("Clone with profile", "클론에 사용할 프로필")}{" "}
                      <Select
                        required
                        value={cloneAuthor || (preferred?.account ? preferred.id : "")}
                        onChange={(e) => setCloneAuthor(e.target.value)}
                      >
                        <option value="" disabled>
                          {t("Choose a profile", "프로필 선택")}
                        </option>
                        {options
                          .filter((p) => p.account)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} &lt;{p.email}&gt;
                            </option>
                          ))}
                      </Select>
                    </Label>
                    <Button type="submit" disabled={busy}>
                      {t("Clone repository…", "저장소 클론…")}
                    </Button>
                  </form>
                )}
                {repo && (
                  <>
                    <p>{repo}</p>
                    <Label>
                      {t("Repository author", "저장소 작성자")}{" "}
                      <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
                        <option value="">
                          {t("Use organization default", "조직 기본값 사용")}
                        </option>
                        {options.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} &lt;{p.email}&gt;
                          </option>
                        ))}
                      </Select>
                    </Label>
                    <Button
                      disabled={busy || (!choice && !preferred)}
                      onClick={() =>
                        void run(async () => {
                          const s = await readDirectory();
                          const profile = choice
                            ? s.git?.profiles.find((p) => p.org === org && p.id === choice)
                            : routeGitProfile(s, org, null);
                          if (!profile)
                            throw new Error(t("Choose a Git profile.", "Git 프로필을 선택하세요."));
                          await invoke("apply_git_profile", {
                            repository: repo,
                            name: profile.name,
                            email: profile.email,
                          });
                          await updateDirectory((s) => {
                            if (choice) return bindGitProfile(s, org, repo, choice);
                            if (!s.git) return s;
                            return {
                              ...s,
                              git: {
                                ...s.git,
                                bindings: s.git.bindings.filter(
                                  (b) => b.org !== org || b.repository !== repo,
                                ),
                              },
                            };
                          });
                          setMessage(t("Repository author applied", "저장소 작성자를 적용했어요"));
                        })
                      }
                    >
                      {t("Apply Git author", "Git 작성자 적용")}
                    </Button>
                  </>
                )}
              </>
            )}
          </>
        )}
        {message && <output>{message}</output>}
      </CardContent>
    </Card>
  );
}
