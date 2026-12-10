import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useId, useState } from "react";
import { attempt } from "../attempt";
import { PairedChrome } from "./PairedChrome";
type Review = { origin: string; accounts: { id: string; label: string }[]; ticket?: string };
export function SavedLogin({
  org,
  tab,
  url,
  ko,
}: { org: string; tab: string; url: string; ko: boolean }) {
  const [review, setReview] = useState<Review | null>(null);
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, notice] = useState("");
  const [error, fail] = useState("");
  const labels = useId();
  const t = (en: string, kr: string) => (ko ? kr : en);
  const act = <T,>(action: Record<string, unknown>) =>
    invoke<T>("browser_login", { org, tab, action });
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    fail("");
    notice("");
    await attempt(
      async () => {
        await work();
      },
      async (cause) => {
        fail(String(cause));
        setReview(null);
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function open(mode: "list" | "review") {
    select("");
    setReview(await act<Review>({ kind: mode }));
  }
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <PairedChrome
        org={org}
        url={`${new URL(url).origin}/`}
        ko={ko}
        label={t("Open site in paired Chrome", "연결한 Chrome에서 사이트 열기")}
      />
      {url.startsWith("https://") && (
        <>
          <Button variant="outline" disabled={busy} onClick={() => run(() => open("list"))}>
            {t("Manage site logins", "사이트 로그인 관리")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => run(() => open("review"))}>
            {t("Review saved login", "저장한 로그인 검토")}
          </Button>
        </>
      )}
      {review && (
        <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
          <legend className="px-1 text-[13px] font-medium">{review.origin}</legend>
          {review.accounts.length > 0 && (
            <>
              <Label htmlFor={labels} className="text-[13px] font-medium">
                {t("Saved account", "저장된 계정")}
              </Label>
              <Select
                id={labels}
                label={t("Saved account", "저장된 계정")}
                value={selected}
                onValueChange={select}
                options={[
                  { value: "", label: t("Select an account", "계정 선택") },
                  ...review.accounts.map((a) => ({ value: a.id, label: a.label })),
                ]}
              />
              {review.ticket ? (
                <Button
                  disabled={!selected || busy}
                  onClick={() =>
                    run(async () => {
                      await act({ kind: "fill", ticket: review.ticket, id: selected });
                      setReview(null);
                      notice(
                        t(
                          "Login fields filled. Review the page before signing in.",
                          "로그인 정보를 채웠어요. 내용을 확인한 뒤 로그인하세요.",
                        ),
                      );
                    })
                  }
                >
                  {t("Fill login without submitting", "제출 없이 로그인 채우기")}
                </Button>
              ) : (
                <Button
                  disabled={!selected || busy}
                  onClick={() =>
                    run(async () => {
                      await act({ kind: "forget", id: selected, origin: review.origin });
                      await open("list");
                    })
                  }
                >
                  {t("Forget selected login", "선택한 로그인 삭제")}
                </Button>
              )}
            </>
          )}
          {review.ticket && review.accounts.length === 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t("Save an account for this site first.", "먼저 이 사이트의 계정을 저장하세요.")}
            </p>
          )}
          {!review.ticket && (
            <form
              className="flex flex-col items-start gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const data = new FormData(form);
                const credential = {
                  username: String(data.get("username") || ""),
                  password: String(data.get("password") || ""),
                };
                const label = String(data.get("label") || "");
                form.reset();
                void run(async () => {
                  await act({ kind: "save", origin: review.origin, label, credential });
                  await open("list");
                });
              }}
            >
              <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                {t("Account label", "계정 이름")}
                <Input name="label" required maxLength={100} />
              </label>
              <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                {t("Site username", "사이트 사용자 이름")}
                <Input name="username" autoComplete="off" required maxLength={512} />
              </label>
              <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                {t("Site password", "사이트 비밀번호")}
                <Input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={4096}
                />
              </label>
              <Button type="submit" disabled={busy}>
                {t("Save login for this site", "이 사이트의 로그인 저장")}
              </Button>
            </form>
          )}
          <Button variant="ghost" onClick={() => setReview(null)}>
            {t("Close login review", "로그인 검토 닫기")}
          </Button>
        </fieldset>
      )}
      {note && <output className="text-[13px] text-muted-foreground">{note}</output>}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
