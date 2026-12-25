import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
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
  usage: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number | null;
  };
};
export function PolishPanel({ org, onVault }: { org: string; onVault: () => void }) {
  const t = useText();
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
      void call("vault_accounts", { org })
        .then((rows) => {
          if (alive) {
            const items = rows.filter((a) => a.service === "gemini" && !a.archived && a.hasSecret);
            setAccounts(items);
            setAccount(items[0]?.id || "");
          }
        })
        .catch((e) => {
          if (alive)
            setError(
              errorMessage(e, {
                en: "Could not load the polish accounts.",
                ko: "다듬기 목록을 불러오지 못했어요.",
              }),
            );
        });
    return () => {
      alive = false;
    };
  }, [setError, org]);
  async function run() {
    await execute(
      async () => {
        setResult(await call("polish_text", { org, accountId: account, text, humanize }));
      },
      (e) => errorMessage(e, t("Could not finish polishing.", "다듬기 작업을 마치지 못했어요.")),
    );
  }
  return (
    <div className="tool-pane">
      <h2>{t("Polish", "윤문")}</h2>
      <p>
        {t(
          "Gemini Flash · Polishes sentences while keeping the facts and tone.",
          "Gemini Flash · 사실과 말투를 유지하면서 문장을 다듬어요.",
        )}
      </p>
      {!accounts.length ? (
        <Button variant="outline" onClick={onVault}>
          {t("Connect a Gemini key from the Vault", "Vault에서 Gemini 키 연결")}
        </Button>
      ) : (
        <Select
          label={t("Account for polishing", "윤문에 사용할 계정")}
          value={account}
          disabled={busy}
          onValueChange={setAccount}
          options={accounts.map((a) => ({ value: a.id, label: `${a.label} · ${a.org}` }))}
        />
      )}
      <label className="tool-field">
        {t("Original", "원문")}
        <Textarea
          aria-label={t("Text to polish", "윤문 원문")}
          maxLength={5000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("Paste the text to polish", "다듬을 글을 붙여 넣으세요")}
        />
      </label>
      <div className="tool-controls">
        <Checkbox checked={humanize} disabled={busy} onChange={(on) => setHumanize(on)}>
          {t("Apply AI humanizer", "AI 휴머니저 적용")}
        </Checkbox>
        <small>{formatNumber(text.length)} / 5,000</small>
      </div>
      <small>
        {t(
          "When on, the installed humanize-korean skill and rulebook are sent along.",
          "선택하면 설치된 humanize-korean 스킬과 룰북을 함께 전달합니다.",
        )}
      </small>
      <Button
        disabled={busy || !account || !text.trim() || org === "all"}
        onClick={() => void run()}
      >
        {busy ? t("Polishing…", "다듬는 중…") : t("Polish with Flash", "Flash로 윤문")}
      </Button>
      {org === "all" && (
        <p>
          {t(
            "Choose an organization or Shared in the sidebar.",
            "사이드바에서 조직 또는 공용을 선택하세요.",
          )}
        </p>
      )}
      <ErrorLine>{error}</ErrorLine>
      {result && (
        <section>
          <label className="tool-field">
            {t("Polished text", "윤문 결과")}
            <Textarea
              aria-label={t("Polished text", "윤문 결과")}
              value={result.text}
              onChange={(e) => setResult({ ...result, text: e.target.value })}
            />
          </label>
          <CopyButton
            variant="outline"
            text={result.text}
            onFailure={() =>
              setError(
                t(
                  "Could not copy. Select the result yourself.",
                  "복사하지 못했습니다. 결과를 직접 선택해 주세요.",
                ),
              )
            }
          >
            {t("Copy", "복사")}
          </CopyButton>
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
