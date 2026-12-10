import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import type { Language } from "../onboarding/model";
import type { Directory } from "../organizations/policy";
import { CalendarAgenda } from "./CalendarAgenda";

type Bucket = "reply" | "important" | "normal";
type Summary = { id: number; title: string; bucket: Bucket; count: number };
const names: Record<Bucket, [string, string]> = {
  reply: ["Needs reply", "답장 필요"],
  important: ["Important", "중요"],
  normal: ["For information", "알아둘 것"],
};
function OrganizationNotices({
  org,
  name,
  language,
}: { org: string; name: string; language: Language }) {
  const [items, setItems] = useState<Summary[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let revision = 0;
    const refresh = () => {
      revision += 1;
      const run = revision;
      void invoke<Summary[]>("inbox_action", { request: { kind: "summary", organization: org } })
        .then((value) => {
          if (active && run === revision) {
            setItems(value);
            setError("");
          }
        })
        .catch((e) => {
          if (active && run === revision) setError(String(e));
        });
    };
    refresh();
    const update = (event: Event) => {
      if ((event as CustomEvent).detail === org) refresh();
    };
    window.addEventListener("t2e:notice-change", update);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("t2e:notice-change", update);
      window.removeEventListener("focus", refresh);
      active = false;
    };
  }, [org]);
  if (error) return <p role="alert">{error}</p>;
  if (items.length === 0) return null;
  const heading = `${name} · ${language === "ko" ? "읽지 않은 알림" : "Unread notifications"}`;
  return (
    <section aria-label={heading}>
      <h2>{heading}</h2>
      {(Object.keys(names) as Bucket[]).map((bucket) => {
        const notices = items.filter((n) => n.bucket === bucket);
        const first = notices[0];
        if (!first) return null;
        return (
          <Card key={bucket}>
            <CardHeader>
              <CardTitle>
                {names[bucket][language === "ko" ? 1 : 0]} · {first.count}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul>
                {notices.map((n) => (
                  <li key={n.id}>{n.title}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </section>
  );
}
export function TodayNotices({
  directory,
  language,
}: { directory: Directory; language: Language }) {
  return (
    <>
      <CalendarAgenda key={directory.current ?? "all"} directory={directory} language={language} />
      {directory.organizations
        .filter((o) => !directory.current || directory.current === o.id)
        .map((o) => (
          <OrganizationNotices key={o.id} org={o.id} name={o.name} language={language} />
        ))}
    </>
  );
}
