import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { type Proposal, botAction } from "./controls";
export function BotManagement({
  ko,
  organizations,
  onChange,
}: { ko: boolean; organizations: string[]; onChange: () => void }) {
  const [hidden, setHidden] = useState(false);
  const [rows, setRows] = useState<{ org: string; proposal: Proposal }[]>([]);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const key = JSON.stringify([organizations, hidden, revision]);
  useEffect(() => {
    let live = true;
    const [orgs, show] = JSON.parse(key) as [string[], boolean, number];
    void Promise.all(
      orgs.map(async (org) =>
        (await botAction<Proposal[]>(org, { kind: "proposals", dismissed: show })).map(
          (proposal) => ({ org, proposal }),
        ),
      ),
    ).then(
      (list) => {
        if (live) {
          setRows(list.flat());
          setError("");
        }
      },
      (err) => {
        if (live) setError(String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [key]);
  const t = (en: string, kr: string) => (ko ? kr : en);
  return (
    <div className="tool-pane bots-page">
      <div className="bots-manage-overview">
        <div className="tool-controls">
          <h2>{t("Bot management", "봇 관리")}</h2>
          <Button
            variant="outline"
            onClick={() => {
              setRows([]);
              setHidden(!hidden);
            }}
          >
            {hidden
              ? t("Hide dismissed suggestions", "숨긴 제안 감추기")
              : t("Show dismissed suggestions", "숨긴 제안 보기")}
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        <p className="bot-meta">
          {t(
            "Select a bot on the left to open its conversation. Use settings above the chat or in the list to change its name, responsibilities, memory, scope and character.",
            "왼쪽에서 봇을 누르면 그 봇과의 대화가 열려요. 대화 위의 설정 버튼이나 목록의 관리 버튼을 누르면 이름, 담당 업무, 기억, 범위, 캐릭터를 바꿀 수 있어요.",
          )}
        </p>
        {!!rows.length && (
          <section className="bots-manage-proposed">
            <h3>{t("Suggested bots", "제안된 봇")}</h3>
            <div className="bots-grid">
              {rows.map(({ org, proposal: p }) => (
                <article key={p.id}>
                  <h3>{p.definition.name}</h3>
                  <p>{p.definition.duty}</p>
                  {!p.dismissed && (
                    <Button
                      onClick={() =>
                        void botAction(org, { kind: "decide", proposal: p.id, approve: true }).then(
                          () => {
                            refresh((v) => v + 1);
                            onChange();
                          },
                          (err) => setError(String(err)),
                        )
                      }
                    >
                      {t("Create bot", "만들기")}
                    </Button>
                  )}
                </article>
              ))}
            </div>
          </section>
        )}
        <div className="bot-howto">
          <h3>{t("Making a bot", "봇 만들기")}</h3>
          <ol>
            <li>
              {t(
                "Ask in Today or a project conversation, “Make a bot for this work.” T2E will show a suggestion card.",
                "오늘이나 프로젝트 대화에서 “이 일을 맡을 봇 만들어 줘”라고 말해 보세요. 티투이가 봇 제안 카드를 보여 줘요.",
              )}
            </li>
            <li>
              {t(
                "When requests repeat, a bot suggestion appears in Today. Select Create to accept it.",
                "반복되는 요청이 쌓이면 오늘 화면 위에 봇 제안이 올라와요. 만들기를 누르면 돼요.",
              )}
            </li>
          </ol>
          <p>
            {t(
              "The bot starts work when you choose Create on the card.",
              "카드에서 만들기를 눌러야 봇이 일을 시작해요.",
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
