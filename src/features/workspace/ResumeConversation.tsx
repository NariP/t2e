import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { visibleResource } from "../organizations/preferences";
import { usePrivacy } from "../organizations/preferences-store";
import { query } from "./api";
type Entry = {
  id: string;
  title: string;
  space: string;
  spaceName: string;
  bot: string | null;
  org: string;
};
export function ResumeConversation({
  id,
  ko,
  onOpen,
}: { id: string; ko: boolean; onOpen: (space: string, id: string) => void }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState("");
  const privacy = usePrivacy();
  useEffect(() => {
    let live = true;
    query<Entry[]>({ kind: "relayTargets", id })
      .then((rows) => {
        if (live) setEntries(rows);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [id]);
  const title = ko ? "대화 이어하기" : "Resume conversation";
  const visible = entries.filter((r) => visibleResource(privacy, r.org, r.bot));
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {error && <p role="alert">{error}</p>}
      {visible.length === 0 && (
        <p>
          {ko
            ? "이 조직에 이어갈 다른 대화가 없어요."
            : "No other conversations in this organization."}
        </p>
      )}
      {visible.map((r) => (
        <Button key={r.id} variant="outline" onClick={() => onOpen(r.space, r.id)}>
          {r.title} · {r.spaceName}
        </Button>
      ))}
    </section>
  );
}
