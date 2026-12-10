import { useEffect, useRef, useState } from "react";
import { useDirectory } from "../../features/organizations/store";
import { type Draft, todayCall } from "../../features/today/Requests";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Icon } from "./SidebarIcon";

type Screen<T> = { id: T; label: string; icon: string };
type Request = { org: string; name: string; draft: Draft };

export function QuickFind<T extends string>({
  ko,
  screens,
  onNavigate,
  onClose,
}: {
  ko: boolean;
  screens: Screen<T>[];
  onNavigate: (route: T) => void;
  onClose: () => void;
}) {
  const { directory } = useDirectory();
  const [term, setTerm] = useState("");
  const [picked, pick] = useState<Request | null>(null);
  const [requests, setRequests] = useState<Request[]>([]);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const t = (en: string, kr: string) => (ko ? kr : en);
  const scope = JSON.stringify(
    directory?.organizations
      .filter((o) => !directory.current || o.id === directory.current)
      .map((o) => [o.id, o.name]) ?? [],
  );
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (typeof el.showModal === "function") el.showModal();
    else el.open = true;
    input.current?.focus();
    return () => {
      el.close?.();
    };
  }, []);
  useEffect(() => {
    let live = true;
    const orgs = JSON.parse(scope) as [string, string][];
    void Promise.all(
      orgs.map(async ([org, name]) =>
        (await todayCall<Draft[]>(org, { kind: "drafts" })).map((draft) => ({ org, name, draft })),
      ),
    ).then(
      (all) => {
        if (live) {
          setRequests(all.flat());
          setError("");
        }
      },
      (e) => {
        if (live) setError(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [scope]);
  const needle = term.trim().toLocaleLowerCase();
  const destinations = screens.filter((s) => s.label.toLocaleLowerCase().includes(needle));
  const matches = needle
    ? requests.filter((r) => r.draft.text.toLocaleLowerCase().includes(needle)).slice(0, 5)
    : [];
  return (
    <dialog
      className="search-dialog"
      ref={dialog}
      aria-labelledby="quick-find-title"
      onCancel={onClose}
      onPointerDown={(e) => {
        if (e.target === dialog.current) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <header>
        <h2 id="quick-find-title">
          {picked ? t("Saved request", "저장된 요청") : t("Quick find", "빠르게 찾기")}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Close search", "닫기")}
          onClick={onClose}
        >
          <Icon name="X" size={16} />
        </Button>
      </header>
      {picked ? (
        <>
          <p>
            {picked.name} · {picked.draft.runner}
          </p>
          <p className="task-detail-text">{picked.draft.text}</p>
          <Button variant="outline" onClick={() => pick(null)}>
            {t("Back", "뒤로")}
          </Button>
        </>
      ) : (
        <>
          <p>{t("Search screens or saved requests.", "화면이나 저장된 요청을 검색하세요.")}</p>
          <label className="search-input" htmlFor="quick-find-term">
            <Icon name="Search" size={18} />
            <Input
              id="quick-find-term"
              ref={input}
              aria-label={t("Search term", "검색어")}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              placeholder={t("Search screens and requests…", "화면, 요청 검색…")}
            />
          </label>
          <div className="search-results">
            {destinations.map((s) => (
              <Button
                variant="ghost"
                key={s.id}
                onClick={() => {
                  onNavigate(s.id);
                  onClose();
                }}
              >
                <Icon name={s.icon} size={17} />
                {s.label}
                <Icon name="ArrowRight" size={14} />
              </Button>
            ))}
            {matches.map((r) => (
              <Button variant="ghost" key={`${r.org}-${r.draft.id}`} onClick={() => pick(r)}>
                <Icon name="Mail" size={17} />
                <span>{r.draft.text}</span>
                <small>{r.name}</small>
              </Button>
            ))}
            {!destinations.length && !matches.length && (
              <p>{t("No matching screens or requests.", "일치하는 화면이나 요청이 없어요.")}</p>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
