import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import type { FormPreview as Preview } from "@/lib/ipc.generated";
import { PERSONAL, orgName, tagLabel } from "@/lib/orgs";
import { call } from "@/lib/workspace";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
const fields = [
  "name",
  "email",
  "tel",
  "street-address",
  "postal-code",
  "organization",
  "organization-title",
  "address-level2",
  "country-name",
] as const;
type FieldKey = (typeof fields)[number];
const fieldLabels = (t: Text): Record<FieldKey, string> => ({
  name: t("Name", "이름"),
  email: t("Email", "이메일"),
  tel: t("Phone", "연락처"),
  "street-address": t("Address", "주소"),
  "postal-code": t("Postal code", "우편번호"),
  organization: t("Company or organization", "회사·소속"),
  "organization-title": t("Job title", "직함"),
  "address-level2": t("City", "도시"),
  "country-name": t("Country", "국가"),
});
const inputTypes: Partial<Record<FieldKey, "email" | "tel">> = { email: "email", tel: "tel" };
type Profile = Preview["profile"];
export function BrowserAutofill({
  org,
  tab,
  onClose,
}: { org: string; tab: string; onClose: () => void }) {
  const t = useText();
  const labels = fieldLabels(t);
  const [profile, setProfile] = useState<Profile>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [loaded, setLoaded] = useState(false);
  function applyPreview(p: Preview) {
    setPreview(p);
    setProfile(p.profile);
    setSelected(p.fields.filter((f) => p.profile[f.key]?.trim()).map((f) => f.ref));
    setEditing(!Object.values(p.profile).some((v) => v.trim()));
  }
  const applyPreviewNow = useEffectEvent(applyPreview);
  useEffect(() => {
    let live = true;
    let failed = t("Couldn't load your info.", "내 정보를 불러오지 못했어요.");
    void call("browser_form_profile", { org })
      .then(async (profile) => {
        const p = profile ?? {};
        if (!live) return;
        setProfile(p);
        setLoaded(true);
        if (!Object.values(p).some((v) => v.trim())) {
          setEditing(true);
          return;
        }
        failed = t("Couldn't check the fields to fill.", "입력할 항목을 확인하지 못했어요.");
        const v = await call("browser_form_prepare", { org, tab });
        if (live) applyPreviewNow(v);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, failed));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [org, tab, t]);
  async function review(save: boolean) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (save) await call("browser_form_profile", { org, profile });
        applyPreview(await call("browser_form_prepare", { org, tab }));
        setEditing(false);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't check the fields to fill.", "입력할 항목을 확인하지 못했어요."),
          ),
        );
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function fill() {
    if (!preview) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        const r = await call("browser_form_fill", {
          org,
          tab,
          ticket: preview.ticket,
          refs: selected,
        });
        setResult(
          r.filled === 1
            ? t(
                "Filled 1 field. Nothing was submitted, so check it on the web page.",
                "{count}개 항목을 입력했어요. 제출하지 않았으니 웹페이지에서 확인해 주세요.",
                { count: r.filled },
              )
            : t(
                "Filled {count} fields. Nothing was submitted, so check it on the web page.",
                "{count}개 항목을 입력했어요. 제출하지 않았으니 웹페이지에서 확인해 주세요.",
                { count: r.filled },
              ),
        );
        setPreview(null);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t(
              "Couldn't fill in your info. It won't retry on its own, so check the web page and open this again.",
              "내 정보를 입력하지 못했어요. 자동으로 다시 입력하지 않으니 웹페이지를 확인한 뒤 다시 열어 주세요.",
            ),
          ),
        );
        setPreview(null);
      },
      () => {
        setBusy(false);
      },
    );
  }
  const canEditProfile = !result && !editing && loaded;
  function renderFields() {
    if (editing)
      return (
        <>
          <div className="browser-profile-fields">
            {fields.map((key) => (
              <label key={key} data-field={key}>
                <span>{labels[key]}</span>
                <Input
                  aria-label={t("Autofill {label}", "자동 입력 {label}", { label: labels[key] })}
                  autoComplete="off"
                  type={inputTypes[key] ?? "text"}
                  value={profile[key] || ""}
                  maxLength={160}
                  disabled={busy || !loaded}
                  onChange={(e) => setProfile((p) => ({ ...p, [key]: e.target.value }))}
                />
              </label>
            ))}
          </div>
          <p className="browser-autofill-help">
            {t(
              "Only the info you enter is used. Don't save passwords or payment details here.",
              "입력한 정보만 사용해요. 비밀번호·결제 정보는 여기에 저장하지 마세요.",
            )}
          </p>
        </>
      );
    if (!preview) return null;
    return (
      <>
        <p className="browser-autofill-destination">
          {t("Site to fill", "입력할 사이트")} <strong>{new URL(preview.url).origin}</strong>
        </p>
        <p className="browser-autofill-help">
          {t(
            "The chosen info is filled into this site. The site can read or autosave values even before you submit.",
            "선택한 정보를 이 사이트에 입력해요. 제출 전에도 사이트가 값을 읽거나 자동 저장할 수 있어요.",
          )}
        </p>
        <div className="browser-autofill-fields">
          {preview.fields.map((f) => (
            <Checkbox
              key={f.ref}
              checked={selected.includes(f.ref)}
              disabled={busy || !profile[f.key]?.trim()}
              onChange={(on) =>
                setSelected((old) => (on ? [...old, f.ref] : old.filter((v) => v !== f.ref)))
              }
            >
              <span>
                <strong>{labels[f.key as FieldKey]}</strong>
                <span>{profile[f.key] || t("No saved info", "저장된 정보 없음")}</span>
              </span>
            </Checkbox>
          ))}
        </div>
        {!preview.fields.length && (
          <p>
            {t(
              "Couldn't find empty fields to fill. Fill in forms inside other frames or special fields yourself.",
              "자동으로 연결할 빈 입력칸을 찾지 못했어요. 다른 프레임 안의 폼이나 특수 입력칸은 직접 작성해 주세요.",
            )}
          </p>
        )}
        <p className="browser-autofill-help">
          {t(
            "Filled-in content isn't overwritten, and nothing is submitted or agreed to.",
            "이미 입력한 내용은 덮어쓰지 않고, 제출·약관 동의는 하지 않아요.",
          )}
        </p>
      </>
    );
  }

  function renderPrimaryAction() {
    if (editing)
      return (
        <Button disabled={busy || !loaded} onClick={() => void review(true)}>
          {t("Save and check fields", "저장하고 항목 확인")}
        </Button>
      );
    if (!preview) return null;
    return (
      <Button disabled={busy || !selected.length} onClick={() => void fill()}>
        {t("Fill chosen ({count})", "선택한 {count}개 입력", { count: selected.length })}
      </Button>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="browser-autofill-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {editing ? t("My info", "내 정보") : t("Fill with my info", "내 정보로 채우기")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "{space} space · Saved encrypted in the T2E vault.",
              "{space} 공간 · 티투이 금고에 암호화해 저장해요.",
              { space: org === PERSONAL ? orgName(org) : tagLabel(org) },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="browser-autofill-body">
          {busy && <output>{t("Checking…", "확인 중…")}</output>}
          {renderFields()}
          {result && <output>{result}</output>}
          <ErrorLine>{error}</ErrorLine>
          <div className="browser-session-actions">
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {result ? t("Check web page", "웹페이지 확인") : t("Close", "닫기")}
            </Button>
            {canEditProfile && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  setError("");
                }}
              >
                {t("Edit my info", "내 정보 수정")}
              </Button>
            )}
            {renderPrimaryAction()}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
