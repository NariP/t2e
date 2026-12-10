import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { updateDirectory, useDirectory } from "../organizations/store";

import { AccountMapping } from "./AccountMapping";
import { type ImportReport, ImportSummary } from "./ImportSummary";
import { PreferenceImport } from "./PreferenceImport";
import {
  type LegacyAccount,
  type OrgProposal,
  type Scope,
  acceptDirectory,
  initialAccountScope,
} from "./mapping";

type Preview = {
  accounts?: LegacyAccount[];
  preferences?: Record<string, string>;
  ticket: string;
  counts: Record<string, number>;
  organizations: string[];
  deferred: string[];
  attachedMessages: number;
};
export function Migration({ korean: ko }: { korean: boolean }) {
  const { directory, error: directoryError } = useDirectory();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [proposals, setProposals] = useState<OrgProposal[]>([]);
  const [overrides, setOverrides] = useState<Record<string, Scope>>({});
  const [directoryAccepted, accept] = useState(false);
  const [mapped, setMapped] = useState<Record<string, string>>({});
  const [report, setReport] = useState<ImportReport | null | undefined>(undefined);
  const [result, setResult] = useState<Record<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await work();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  };
  const options = [
    ...(directory?.organizations ?? []),
    ...proposals.filter((p) => !directory?.organizations.some((o) => o.id === p.id)),
  ];
  const candidates = preview?.accounts ?? [];
  const scope = (account: LegacyAccount) =>
    overrides[account.id] ?? initialAccountScope(account, mapped);
  const needsDirectory =
    candidates.some((account) => !directory?.accounts.some((a) => a.id === account.id)) ||
    Object.values(mapped).some((id) => !directory?.organizations.some((o) => o.id === id));
  return (
    <div>
      <Button
        variant="outline"
        disabled={busy || !directory || !!preview}
        onClick={() =>
          submit(async () => {
            if (!isTauri())
              throw new Error(
                ko ? "Mac 앱에서 백업을 선택해 주세요." : "Choose a backup in the Mac app.",
              );
            const next = await invoke<Preview | null>("migration_preview");
            if (!next) return;
            const newOrgs: OrgProposal[] = [];
            const map: Record<string, string> = {};
            for (const source of next.organizations) {
              let org =
                source === "hobby"
                  ? "personal"
                  : directory?.organizations.find(
                      (org) => org.name.toLowerCase() === source.toLowerCase(),
                    )?.id;
              if (!org && source !== "shared") {
                org = crypto.randomUUID();
                newOrgs.push({ id: org, name: source });
              }
              map[source] = org ?? "";
            }
            setProposals(newOrgs);
            setOverrides({});
            accept(false);
            setReport(undefined);
            setPreview(next);
            setMapped(map);
            setResult(null);
          })
        }
      >
        {ko ? "백업 가져오기" : "Import a backup"}
      </Button>
      {!preview && (
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void submit(async () =>
              setReport(await invoke<ImportReport | null>("migration_last_report")),
            )
          }
        >
          {ko ? "마지막 이관 결과" : "Last import report"}
        </Button>
      )}
      {report === null && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {ko ? "기록된 복사가 없어요." : "No recorded import."}
        </p>
      )}
      {report && !preview && <ImportSummary ko={ko} report={report} busy={busy} submit={submit} />}
      {preview && (
        <div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko
              ? "이 백업에서 복사할 프로젝트·대화·메시지를 확인하세요."
              : "Review the projects, conversations, and messages in this backup."}
          </p>
          <dl className="grid gap-1 text-[13px] [&_div]:flex [&_div]:gap-2 [&_dt]:text-muted-foreground">
            {Object.entries(preview.counts).map(([type, total]) => (
              <div key={type}>
                <dt>{type}</dt>
                <dd>{total}</dd>
              </div>
            ))}
          </dl>
          {preview.preferences && Object.keys(preview.preferences).length > 0 && (
            <PreferenceImport key={preview.ticket} values={preview.preferences} ko={ko} />
          )}
          {Object.entries(mapped).map(([source, target]) => (
            <Label key={source} className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {source}
              <Select
                label={source}
                value={target}
                disabled={directoryAccepted}
                onValueChange={(next) => {
                  setMapped({ ...mapped, [source]: next });
                  setOverrides({});
                }}
                options={[
                  { value: "", label: ko ? "대상 조직 선택" : "Choose destination organization" },
                  ...options.map((org) => ({ value: org.id, label: org.name })),
                ]}
              />
            </Label>
          ))}
          {!directoryAccepted && (
            <AccountMapping
              accounts={candidates}
              selected={scope}
              organizations={options.filter(
                (o) =>
                  directory?.organizations.some((e) => e.id === o.id) ||
                  Object.values(mapped).includes(o.id),
              )}
              change={(id, next) => setOverrides({ ...overrides, [id]: next })}
              ko={ko}
            />
          )}
          {needsDirectory && !directoryAccepted && (
            <Button
              disabled={
                busy ||
                Object.values(mapped).some((v) => !v) ||
                candidates.some((a) => !scope(a).owner)
              }
              onClick={() =>
                submit(async () => {
                  await updateDirectory((s) =>
                    acceptDirectory(
                      s,
                      proposals,
                      mapped,
                      candidates.map((a) => ({ ...a, ...scope(a) })),
                    ),
                  );
                  accept(true);
                })
              }
            >
              {ko ? "조직 및 계정 설정 등록" : "Register organizations and account settings"}
            </Button>
          )}
          {(preview.counts.routine ?? 0) > 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "루틴은 모두 일시정지 상태로 복사합니다. 소피의 예약을 끈 뒤 실행 대기열에서 켜세요."
                : "Imported routines stay paused. Turn off their schedules in the old app before enabling them in the execution queue."}
            </p>
          )}
          {(preview.counts.project ?? 0) > 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "복사한 뒤 작업 공간 → 폴더 연결에서 가져온 프로젝트의 현재 폴더를 선택하세요. 기존 대화와 생성물이 다시 연결돼요."
                : "After copying, open Workspace → Connect folder and choose the current folder for each imported project. Its conversations and local outputs will be available there."}
            </p>
          )}
          {preview.attachedMessages > 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? `메시지 ${preview.attachedMessages}건의 첨부 파일도 함께 복사합니다.`
                : `Files from ${preview.attachedMessages} messages will also be copied.`}
            </p>
          )}
          {preview.deferred.length > 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko ? "원본에서 따로 이전할 항목" : "Remaining items to migrate separately"} —{" "}
              {preview.deferred.join(", ")}
            </p>
          )}
          <Button
            disabled={busy || needsDirectory || Object.values(mapped).some((v) => !v)}
            onClick={() =>
              submit(async () => {
                const counts = await invoke<Record<string, number>>("migration_apply", {
                  ticket: preview.ticket,
                  organizations: mapped,
                });
                setPreview(null);
                setResult(counts);
              })
            }
          >
            {ko ? "작업 공간 복사" : "Copy workspace data"}
          </Button>
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              submit(async () => {
                await invoke("migration_cancel", { ticket: preview.ticket });
                setPreview(null);
              })
            }
          >
            {ko ? "취소" : "Cancel"}
          </Button>
        </div>
      )}
      {result && (
        <output className="text-[13px] text-muted-foreground">
          {ko ? "새로 복사한 항목" : "New items copied"} ·{" "}
          {Object.entries(result)
            .map(([k, v]) => `${k} ${v}`)
            .join(" / ") || "0"}
        </output>
      )}
      {(error || directoryError) && (
        <p role="alert" className="text-[13px] text-destructive">
          {error || directoryError}
        </p>
      )}
    </div>
  );
}
