import { Button } from "@/components/ui/button";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

export type ImportReport = {
  counts: Record<string, number>;
  added: Record<string, number>;
  existing: Record<string, number>;
  deferred: string[];
};

type IdPage = { rows: [string, string][]; next: string | null };

export function ImportSummary({
  ko,
  report,
  busy,
  submit,
}: {
  ko: boolean;
  report: ImportReport;
  busy: boolean;
  submit: (work: () => Promise<void>) => Promise<void>;
}) {
  const [ids, setIds] = useState<(IdPage & { kind: string }) | null>(null);
  function load(kind: string, after: string | null) {
    void submit(async () => {
      const page = await invoke<IdPage>("migration_id_page", { kind, after });
      setIds({ kind, ...page });
    });
  }
  return (
    <section aria-label={ko ? "마지막 이관 결과" : "Last import report"}>
      <table>
        <thead>
          <tr>
            <th>{ko ? "유형" : "Type"}</th>
            <th>{ko ? "백업" : "In backup"}</th>
            <th>{ko ? "복사" : "Copied"}</th>
            <th>{ko ? "기존" : "Already copied"}</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(report.counts).map(([kind, count]) => (
            <tr key={kind} data-kind={kind}>
              <th>
                {report.added[kind] || report.existing[kind] ? (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={ko ? `${kind} ID 보기` : `View ${kind} IDs`}
                    onClick={() => load(kind, null)}
                  >
                    {kind}
                  </Button>
                ) : (
                  kind
                )}
              </th>
              <td>{count}</td>
              <td>{report.added[kind] ?? 0}</td>
              <td>{report.existing[kind] ?? 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ids && (
        <div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {ko ? "이 프로필의 전체 이관 기록" : "ID history across imports in this profile"} ·{" "}
            {ids.kind}
          </p>
          <table aria-label={ko ? "이관 ID 기록" : "Imported ID history"}>
            <thead>
              <tr>
                <th>{ko ? "원본 ID" : "Source ID"}</th>
                <th>{ko ? "대상 ID" : "Destination ID"}</th>
              </tr>
            </thead>
            <tbody>
              {ids.rows.map(([source, target]) => (
                <tr key={source}>
                  <td>{source}</td>
                  <td>{target}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ids.next && (
            <Button variant="ghost" disabled={busy} onClick={() => load(ids.kind, ids.next)}>
              {ko ? "다음 ID" : "Next IDs"}
            </Button>
          )}
        </div>
      )}
      {report.counts.account || report.counts.preference ? (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {ko
            ? "계정과 설정은 개별 선택에서 적용돼요. 표의 복사 수는 작업 공간 복사로 처리한 건수예요."
            : "Accounts and preferences are applied separately. Copy counts cover workspace records."}
        </p>
      ) : null}
      {report.deferred.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-[13px]">
          {report.deferred.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
