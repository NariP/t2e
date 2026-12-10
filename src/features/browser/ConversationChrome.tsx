import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { PairedChrome } from "./PairedChrome";
type Thread = { id: string; title: string; name: string };
export function ConversationChrome({ org, url, ko }: { org: string; url: string; ko: boolean }) {
  const [threads, set] = useState<Thread[] | null>(null);
  const [target, choose] = useState("");
  const [error, fail] = useState("");
  const [busy, block] = useState(false);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    block(true);
    fail("");
    await attempt(
      work,
      async (e) => fail(String(e)),
      async () => block(false),
    );
  }
  return (
    <section>
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() =>
          run(async () =>
            set(
              await invoke<Thread[]>("jobs_control", {
                action: { kind: "conversations", organization: org },
              }),
            ),
          )
        }
      >
        {ko ? "대화별 Chrome 탭 그룹" : "Conversation Chrome groups"}
      </Button>
      {threads && (
        <>
          <label>
            {ko ? "그룹에 연결할 대화" : "Conversation for tab group"}
            <select value={target} onChange={(e) => choose(e.target.value)}>
              <option value="">{ko ? "대화 선택" : "Select conversation"}</option>
              {threads.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.title}
                </option>
              ))}
            </select>
          </label>
          {target && (
            <PairedChrome
              org={org}
              url={url.split(/[?#]/, 1)[0] ?? ""}
              thread={target}
              ko={ko}
              label={ko ? "대화 그룹에 새 탭 열기" : "Open new tab in conversation group"}
            />
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
