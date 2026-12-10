import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { type ChatTask, workerLocations } from "./worker-client";
import { type Location, type Operation, locationOptions } from "./worker-policy";
export function ChatLocation({
  org,
  ko,
  task,
  change,
}: { org: string; ko: boolean; task: ChatTask; change: (v: ChatTask) => void }) {
  const [open, setOpen] = useState(false);
  const [locations, setLocations] = useState<Location[]>([]);
  const [error, setError] = useState("");
  const t = (a: string, k: string) => (ko ? k : a);
  const options = task.operation === "chat" ? [] : locationOptions(locations, task.operation);
  return (
    <section>
      <Button
        variant="ghost"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open) void workerLocations(org).then(setLocations, (e) => setError(String(e)));
        }}
      >
        {t("Task location", "작업 위치")}
      </Button>
      {open && (
        <>
          <p>{t("Default location · This Mac", "기본 위치 · 이 Mac")}</p>
          <Label>
            {t("Task type", "작업 종류")}
            <Select
              value={task.operation}
              onChange={(e) =>
                change({
                  operation: e.target.value as Operation | "chat",
                  location: "mac",
                  name: "This Mac",
                })
              }
            >
              <option value="chat">{t("Chat", "대화")}</option>
              <option value="record">{t("Save a journal entry", "일지 기록")}</option>
              <option value="githubAccount">{t("Check GitHub account", "GitHub 계정 확인")}</option>
              <option value="browserSite">
                {t("Read current browser site", "현재 브라우저 사이트 조회")}
              </option>
            </Select>
          </Label>
          {task.operation !== "chat" && (
            <Label>
              {t("This task runs on", "이 작업의 실행 위치")}
              <Select
                value={task.location}
                onChange={(e) => {
                  const v = options.find((o) => o.id === e.target.value);
                  if (v) change({ ...task, location: v.id, name: v.name });
                }}
              >
                {!options.some((v) => v.id === "mac") && (
                  <option disabled value="mac">
                    {t("This Mac", "이 Mac")}
                  </option>
                )}
                {options.map((l) => (
                  <option value={l.id} key={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Label>
          )}
          {task.operation === "githubAccount" && !options.length && (
            <p>
              {t(
                "Connect a GitHub account on the worker to run this task.",
                "이 작업을 수행할 서버에 GitHub 계정을 연결하세요.",
              )}
            </p>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </section>
  );
}
