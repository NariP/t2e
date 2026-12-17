import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage } from "@/lib/error-text";
import { formatNumber } from "@/lib/format";
import { useKept } from "@/lib/kept-state";
import { useAction } from "@/lib/use-action";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Textarea } from "./ui/input";
import { Select } from "./ui/select";
type Result = {
  text: string;
  model: string;
  usage: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
};
export function PolishPanel({ org, onVault }: { org: string; onVault: () => void }) {
  const [accounts, setAccounts] = useState<{ id: string; label: string; org: string }[]>([]);
  const [account, setAccount] = useState("");
  const { busy, error, run: execute, setError } = useAction("");
  const [text, setText] = useKept(`polish-draft:${org}`, "");
  const [humanize, setHumanize] = useKept(`polish-humanize:${org}`, false);
  const [result, setResult] = useKept<Result | null>(`polish-result:${org}`, null);
  const [accountsFor, setAccountsFor] = useState(org);
  if (accountsFor !== org) {
    setAccountsFor(org);
    setAccounts([]);
    setAccount("");
  }
  useEffect(() => {
    let alive = true;
    if (nativeWorkspace)
      void call<
        {
          id: string;
          label: string;
          org: string;
          service: string;
          archived: boolean;
          hasSecret: boolean;
        }[]
      >("vault_accounts", { org })
        .then((rows) => {
          if (alive) {
            const items = rows.filter((a) => a.service === "gemini" && !a.archived && a.hasSecret);
            setAccounts(items);
            setAccount(items[0]?.id || "");
          }
        })
        .catch((e) => {
          if (alive) setError(errorMessage(e, "다듬기 목록을 불러오지 못했어요."));
        });
    return () => {
      alive = false;
    };
  }, [setError, org]);
  async function run() {
    await execute(
      async () => {
        setResult(await call<Result>("polish_text", { org, accountId: account, text, humanize }));
      },
      (e) => errorMessage(e, "다듬기 작업을 마치지 못했어요."),
    );
  }
  return (
    <div className="tool-pane">
      <h2>윤문</h2>
      <p>Gemini Flash · 사실과 말투를 유지하면서 문장을 다듬어요.</p>
      {!accounts.length ? (
        <Button variant="outline" onClick={onVault}>
          Vault에서 Gemini 키 연결
        </Button>
      ) : (
        <Select
          label="윤문에 사용할 계정"
          value={account}
          disabled={busy}
          onValueChange={setAccount}
          options={accounts.map((a) => ({ value: a.id, label: `${a.label} · ${a.org}` }))}
        />
      )}
      <label className="tool-field">
        원문
        <Textarea
          aria-label="윤문 원문"
          maxLength={5000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="다듬을 글을 붙여 넣으세요"
        />
      </label>
      <div className="tool-controls">
        <Checkbox checked={humanize} disabled={busy} onChange={(on) => setHumanize(on)}>
          AI 휴머니저 적용
        </Checkbox>
        <small>{formatNumber(text.length)} / 5,000</small>
      </div>
      <small>선택하면 설치된 humanize-korean 스킬과 룰북을 함께 전달합니다.</small>
      <Button
        disabled={busy || !account || !text.trim() || org === "all"}
        onClick={() => void run()}
      >
        {busy ? "다듬는 중…" : "Flash로 윤문"}
      </Button>
      {org === "all" && <p>사이드바에서 조직 또는 공용을 선택하세요.</p>}
      <ErrorLine>{error}</ErrorLine>
      {result && (
        <section>
          <label className="tool-field">
            윤문 결과
            <Textarea
              aria-label="윤문 결과"
              value={result.text}
              onChange={(e) => setResult({ ...result, text: e.target.value })}
            />
          </label>
          <Button
            variant="outline"
            onClick={() =>
              void navigator.clipboard
                .writeText(result.text)
                .catch(() => setError("복사하지 못했습니다. 결과를 직접 선택해 주세요."))
            }
          >
            복사
          </Button>
          <p className="muted">
            {result.model} ·{" "}
            {result.usage?.totalTokenCount == null
              ? "—"
              : formatNumber(result.usage.totalTokenCount)}{" "}
            tokens
          </p>
        </section>
      )}
    </div>
  );
}
