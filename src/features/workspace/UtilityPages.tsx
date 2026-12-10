import { useState } from "react";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Journal } from "../journal/Journal";
import { type RunnerId, runnerChoices } from "../onboarding/model";
import { useDirectory } from "../organizations/store";
import { SkillManager } from "./SkillManager";

export function JournalPage({ ko }: { ko: boolean }) {
  const { directory } = useDirectory();
  return (
    <section className="tool-pane">
      <h2>{ko ? "일지·투두" : "Journal and to-dos"}</h2>
      <Journal
        org={directory?.current ?? null}
        ko={ko}
        onOpen={(space, thread, archived, message) => {
          const params = new URLSearchParams({
            space: space.startsWith("today") ? "today" : space,
            thread,
            archived: String(archived),
            message: String(message),
          });
          location.hash = `workspace?${params}`;
        }}
      />
    </section>
  );
}
export function SkillsPage({ ko }: { ko: boolean }) {
  const [runner, setRunner] = useState<RunnerId>("claude");
  return (
    <section className="tool-pane">
      <div className="tool-controls">
        <h2>{ko ? "스킬 관리" : "Skills"}</h2>
        <Label>
          {ko ? "실행기" : "Runner"}
          <Select value={runner} onChange={(e) => setRunner(e.target.value as RunnerId)}>
            {runnerChoices.map((r) => (
              <option value={r.id} key={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Label>
      </div>
      <SkillManager key={runner} runner={runner} project={null} ko={ko} />
    </section>
  );
}
