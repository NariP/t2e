import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { textFor } from "@/lib/translation";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { useDirectory } from "../organizations/store";

type Profile = { id: string; label: string };
type Listing = { profiles: Profile[]; remembered: string | null };
type Imported = { imported: number; sites: number; skipped: number };
type Action = { kind: "profiles" } | { kind: "chooseFolder" } | { kind: "import"; profile: string };

export function ChromeImport({ org, language }: { org: string; language: "en" | "ko" }) {
  const { directory } = useDirectory();
  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<unknown>(null);
  const [folder, offerFolder] = useState(false);
  const [result, show] = useState<Imported | null>(null);
  const t = textFor(language);
  const name = directory?.organizations.find((o) => o.id === org)?.name ?? org;
  const act = <T,>(action: Action) => invoke<T>("browser_chrome_import", { org, action });
  async function run(work: () => Promise<void>, onError?: () => void) {
    if (busy) return;
    setBusy(true);
    fail(null);
    await attempt(
      work,
      async (cause) => {
        fail(cause);
        onError?.();
      },
      async () => setBusy(false),
    );
  }
  function load(kind: "profiles" | "chooseFolder") {
    return run(
      async () => {
        const next = await act<Listing>({ kind });
        setListing(next);
        select(next.remembered ?? "");
        show(null);
        offerFolder(false);
      },
      () => offerFolder(true),
    );
  }
  function summary(r: Imported) {
    const values = { imported: r.imported, sites: r.sites, skipped: r.skipped };
    if (r.skipped) {
      if (r.sites === 1)
        return t(
          "Imported {imported} cookies for {sites} site. Skipped {skipped} expired or unsupported. Reload open tabs and check each site's sign-in.",
          "사이트 {sites}곳의 쿠키 {imported}개를 가져왔어요. 만료됐거나 옮길 수 없는 {skipped}개는 뺐어요. 열린 탭을 새로고침하고 사이트마다 로그인 상태를 확인하세요.",
          values,
        );
      return t(
        "Imported {imported} cookies for {sites} sites. Skipped {skipped} expired or unsupported. Reload open tabs and check each site's sign-in.",
        "사이트 {sites}곳의 쿠키 {imported}개를 가져왔어요. 만료됐거나 옮길 수 없는 {skipped}개는 뺐어요. 열린 탭을 새로고침하고 사이트마다 로그인 상태를 확인하세요.",
        values,
      );
    }
    if (r.sites === 1)
      return t(
        "Imported {imported} cookies for {sites} site. Reload open tabs and check each site's sign-in.",
        "사이트 {sites}곳의 쿠키 {imported}개를 가져왔어요. 열린 탭을 새로고침하고 사이트마다 로그인 상태를 확인하세요.",
        values,
      );
    return t(
      "Imported {imported} cookies for {sites} sites. Reload open tabs and check each site's sign-in.",
      "사이트 {sites}곳의 쿠키 {imported}개를 가져왔어요. 열린 탭을 새로고침하고 사이트마다 로그인 상태를 확인하세요.",
      values,
    );
  }
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <Button variant="outline" disabled={busy} onClick={() => load("profiles")}>
        {t("Import Chrome logins", "크롬 로그인 가져오기")}
      </Button>
      {listing && (
        <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-xl border border-border/50 bg-card p-4 shadow-[var(--shadow-row)]">
          <legend className="px-1 text-[13px] font-medium">
            {t("Chrome login import", "크롬 로그인 가져오기")}
          </legend>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Chrome profile", "크롬 프로필")}
            <Select
              label={t("Chrome profile", "크롬 프로필")}
              value={selected}
              disabled={busy}
              onValueChange={(next) => {
                select(next);
                show(null);
              }}
              options={[
                { value: "", label: t("Select a profile", "프로필 선택") },
                ...listing.profiles.map((p) => ({ value: p.id, label: p.label })),
              ]}
            />
          </Label>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("Saves into", "저장할 곳")} · {name}
          </p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              "Cookies with the same site, name and path are replaced. Chrome stays unchanged. macOS may ask for Chrome's Keychain access during this import only.",
              "같은 사이트·이름·경로의 쿠키를 덮어써요. Chrome 원본은 그대로예요. 가져오는 동안에만 macOS가 Chrome 키체인 접근 승인을 물을 수 있어요.",
            )}
          </p>
          <div className="inline-card-actions self-stretch">
            <Button variant="outline" disabled={busy} onClick={() => setListing(null)}>
              {t("Close Chrome import", "크롬 가져오기 닫기")}
            </Button>
            <Button
              disabled={busy || !selected}
              onClick={() =>
                run(async () => {
                  show(await act<Imported>({ kind: "import", profile: selected }));
                })
              }
            >
              {busy
                ? t("Importing…", "가져오는 중…")
                : t("Import into this organization", "이 조직으로 가져오기")}
            </Button>
          </div>
        </fieldset>
      )}
      {result && <output className="text-[13px] text-muted-foreground">{summary(result)}</output>}
      <ErrorLine
        error={error}
        failed={t(
          "Couldn't bring in Chrome logins. Check Chrome and try again.",
          "크롬 로그인을 가져오지 못했어요. Chrome을 확인한 뒤 다시 시도해 주세요.",
        )}
      />
      {folder && (
        <Button variant="outline" disabled={busy} onClick={() => load("chooseFolder")}>
          {t("Choose Chrome folder", "Chrome 폴더 선택")}
        </Button>
      )}
    </section>
  );
}
