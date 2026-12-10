import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { useDirectory } from "../organizations/store";

type Profile = { id: string; label: string };
type Listing = { profiles: Profile[]; remembered: string | null };
type Imported = { imported: number; sites: number; skipped: number };
type Action = { kind: "profiles" } | { kind: "chooseFolder" } | { kind: "import"; profile: string };

export function ChromeImport({ org, ko }: { org: string; ko: boolean }) {
  const { directory } = useDirectory();
  const [listing, setListing] = useState<Listing | null>(null);
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [folder, offerFolder] = useState(false);
  const [result, show] = useState<Imported | null>(null);
  const t = (en: string, kr: string) => (ko ? kr : en);
  const name = directory?.organizations.find((o) => o.id === org)?.name ?? org;
  const act = <T,>(action: Action) => invoke<T>("browser_chrome_import", { org, action });
  async function run(work: () => Promise<void>, onError?: () => void) {
    if (busy) return;
    setBusy(true);
    fail("");
    await attempt(
      work,
      async (cause) => {
        fail(String(cause));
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
    const skipped = r.skipped
      ? t(
          ` Skipped ${r.skipped} expired or unsupported.`,
          ` 만료됐거나 옮길 수 없는 ${r.skipped}개는 뺐어요.`,
        )
      : "";
    return (
      t(
        `Imported ${r.imported} cookies for ${r.sites} ${r.sites === 1 ? "site" : "sites"}.`,
        `사이트 ${r.sites}곳의 쿠키 ${r.imported}개를 가져왔어요.`,
      ) +
      skipped +
      t(
        " Reload open tabs and check each site's sign-in.",
        " 열린 탭을 새로고침하고 사이트마다 로그인 상태를 확인하세요.",
      )
    );
  }
  return (
    <section>
      <Button variant="outline" disabled={busy} onClick={() => load("profiles")}>
        {t("Import Chrome logins", "크롬 로그인 가져오기")}
      </Button>
      {listing && (
        <fieldset>
          <legend>{t("Chrome login import", "크롬 로그인 가져오기")}</legend>
          <Label>
            {t("Chrome profile", "크롬 프로필")}
            <Select
              value={selected}
              disabled={busy}
              onChange={(e) => {
                select(e.target.value);
                show(null);
              }}
            >
              <option value="">{t("Select a profile", "프로필 선택")}</option>
              {listing.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Label>
          <p>
            {t("Saves into", "저장할 곳")} · {name}
          </p>
          <p>
            {t(
              "Cookies with the same site, name and path are replaced. Chrome stays unchanged. macOS may ask for Chrome's Keychain access during this import only.",
              "같은 사이트·이름·경로의 쿠키를 덮어써요. Chrome 원본은 그대로예요. 가져오는 동안에만 macOS가 Chrome 키체인 접근 승인을 물을 수 있어요.",
            )}
          </p>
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
          <Button variant="ghost" disabled={busy} onClick={() => setListing(null)}>
            {t("Close Chrome import", "크롬 가져오기 닫기")}
          </Button>
        </fieldset>
      )}
      {result && <output>{summary(result)}</output>}
      {error && <p role="alert">{error}</p>}
      {folder && (
        <Button variant="outline" disabled={busy} onClick={() => load("chooseFolder")}>
          {t("Choose Chrome folder", "Chrome 폴더 선택")}
        </Button>
      )}
    </section>
  );
}
