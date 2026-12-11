import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { PERSONAL, orgName, tagLabel } from "@/lib/orgs";
import { call } from "@/lib/workspace";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
const fields = [
  ["name", "이름"],
  ["email", "이메일"],
  ["tel", "연락처"],
  ["street-address", "주소"],
  ["postal-code", "우편번호"],
  ["organization", "회사·소속"],
  ["organization-title", "직함"],
  ["address-level2", "도시"],
  ["country-name", "국가"],
] as const;
type Profile = Record<string, string>;
type Preview = {
  ticket: string;
  url: string;
  profile: Profile;
  fields: { ref: number; key: string; label: string }[];
};
export function BrowserAutofill({
  org,
  tab,
  onClose,
}: { org: string; tab: string; onClose: () => void }) {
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
    let failed = "내 정보를 불러오지 못했어요.";
    void call<Profile>("browser_form_profile", { org })
      .then(async (p) => {
        if (!live) return;
        setProfile(p);
        setLoaded(true);
        if (!Object.values(p).some((v) => v.trim())) {
          setEditing(true);
          return;
        }
        failed = "입력할 항목을 확인하지 못했어요.";
        const v = await call<Preview>("browser_form_prepare", { org, tab });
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
  }, [org, tab]);
  async function review(save: boolean) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        if (save) await call("browser_form_profile", { org, profile });
        applyPreview(await call<Preview>("browser_form_prepare", { org, tab }));
        setEditing(false);
      },
      (e) => {
        setError(errorMessage(e, "입력할 항목을 확인하지 못했어요."));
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
        const r = await call<{ filled: number; submitted: boolean }>("browser_form_fill", {
          org,
          tab,
          ticket: preview.ticket,
          refs: selected,
        });
        setResult(`${r.filled}개 항목을 입력했어요. 제출하지 않았으니 웹페이지에서 확인해 주세요.`);
        setPreview(null);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            "내 정보를 입력하지 못했어요. 자동으로 다시 입력하지 않으니 웹페이지를 확인한 뒤 다시 열어 주세요.",
          ),
        );
        setPreview(null);
      },
      () => {
        setBusy(false);
      },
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
          <DialogTitle>{editing ? "내 정보" : "내 정보로 채우기"}</DialogTitle>
          <DialogDescription>
            {org === PERSONAL ? orgName(org) : tagLabel(org)} 공간 · 티투이 금고에 암호화해
            저장해요.
          </DialogDescription>
        </DialogHeader>
        <div className="browser-autofill-body">
          {busy && <output>확인 중…</output>}
          {editing ? (
            <>
              <div className="browser-profile-fields">
                {fields.map(([key, label]) => (
                  <label key={key}>
                    <span>{label}</span>
                    <Input
                      aria-label={`자동 입력 ${label}`}
                      autoComplete="off"
                      type={key === "email" ? "email" : key === "tel" ? "tel" : "text"}
                      value={profile[key] || ""}
                      maxLength={160}
                      disabled={busy || !loaded}
                      onChange={(e) => setProfile((p) => ({ ...p, [key]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
              <p className="browser-autofill-help">
                입력한 정보만 사용해요. 비밀번호·결제 정보는 여기에 저장하지 마세요.
              </p>
            </>
          ) : (
            preview && (
              <>
                <p className="browser-autofill-destination">
                  입력할 사이트 <strong>{new URL(preview.url).origin}</strong>
                </p>
                <p className="browser-autofill-help">
                  선택한 정보를 이 사이트에 입력해요. 제출 전에도 사이트가 값을 읽거나 자동 저장할
                  수 있어요.
                </p>
                <div className="browser-autofill-fields">
                  {preview.fields.map((f) => (
                    <Checkbox
                      key={f.ref}
                      checked={selected.includes(f.ref)}
                      disabled={busy || !profile[f.key]?.trim()}
                      onChange={(on) =>
                        setSelected((old) =>
                          on ? [...old, f.ref] : old.filter((v) => v !== f.ref),
                        )
                      }
                    >
                      <span>
                        <strong>{f.label || fields.find(([key]) => key === f.key)?.[1]}</strong>
                        <span>{profile[f.key] || "저장된 정보 없음"}</span>
                      </span>
                    </Checkbox>
                  ))}
                </div>
                {!preview.fields.length && (
                  <p>
                    자동으로 연결할 빈 입력칸을 찾지 못했어요. 다른 프레임 안의 폼이나 특수 입력칸은
                    직접 작성해 주세요.
                  </p>
                )}
                <p className="browser-autofill-help">
                  이미 입력한 내용은 덮어쓰지 않고, 제출·약관 동의는 하지 않아요.
                </p>
              </>
            )
          )}
          {result && <output>{result}</output>}
          {error && (
            <p role="alert" className="browser-autofill-error">
              {error}
            </p>
          )}
          <div className="browser-session-actions">
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {result ? "웹페이지 확인" : "닫기"}
            </Button>
            {!result && !editing && loaded && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setEditing(true);
                  setError("");
                }}
              >
                내 정보 수정
              </Button>
            )}
            {editing ? (
              <Button disabled={busy || !loaded} onClick={() => void review(true)}>
                저장하고 항목 확인
              </Button>
            ) : (
              preview && (
                <Button disabled={busy || !selected.length} onClick={() => void fill()}>
                  선택한 {selected.length}개 입력
                </Button>
              )
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
