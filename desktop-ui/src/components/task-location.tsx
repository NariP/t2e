import {
  type Location,
  MAC,
  MAC_NAME,
  type Operation,
  type TaskChoice,
  locationOptions,
  placeName,
  workerLocations,
} from "@/features/jobs/worker";
import { useEffect, useState } from "react";
import { Radio, RadioGroup } from "./ui/radio-group";
import "./task-location.css";

const kinds: [TaskChoice["operation"], string][] = [
  ["chat", "대화"],
  ["record", "일지 기록"],
  ["githubAccount", "GitHub 계정 확인"],
  ["browserSite", "현재 브라우저 사이트 조회"],
];

export function TaskLocation({
  org,
  task,
  onChange,
  disabled,
}: {
  org: string;
  task: TaskChoice;
  onChange: (task: TaskChoice) => void;
  disabled?: boolean;
}) {
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setLocations(null);
    setError("");
    workerLocations(org).then(
      (rows) => {
        if (live) setLocations(rows);
      },
      (e) => {
        if (live) setError(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [org]);
  const options =
    task.operation === "chat" || !locations ? [] : locationOptions(locations, task.operation);
  const unavailable =
    task.operation !== "chat" && !!locations && !options.some((o) => o.id === task.location);
  useEffect(() => {
    if (unavailable && task.location) onChange({ ...task, location: "", name: "" });
  }, [unavailable, task, onChange]);
  return (
    <fieldset className="task-location" aria-label="작업 위치">
      <p className="task-location-default">기본 위치 · {MAC_NAME}</p>
      <RadioGroup
        className="task-location-choices"
        label="작업 종류"
        value={task.operation}
        disabled={disabled}
        onValueChange={(operation) =>
          onChange({ operation: operation as Operation | "chat", location: MAC, name: MAC_NAME })
        }
      >
        {kinds.map(([value, label]) => (
          <Radio key={value} value={value}>
            {label}
          </Radio>
        ))}
      </RadioGroup>
      {task.operation !== "chat" && (
        <RadioGroup
          className="task-location-choices"
          label="이 작업의 실행 위치"
          value={options.some((o) => o.id === task.location) ? task.location : ""}
          disabled={disabled}
          onValueChange={(id) => {
            const place = options.find((o) => o.id === id);
            if (place) onChange({ ...task, location: place.id, name: placeName(place) });
          }}
        >
          {options.map((place) => (
            <Radio key={place.id} value={place.id}>
              {placeName(place)}
            </Radio>
          ))}
        </RadioGroup>
      )}
      {task.operation === "githubAccount" && locations && !options.length && (
        <p className="task-location-note">이 작업을 수행할 서버에 GitHub 계정을 연결하세요.</p>
      )}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </fieldset>
  );
}
