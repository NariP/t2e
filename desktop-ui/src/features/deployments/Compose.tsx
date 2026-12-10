import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { attempt } from "../attempt";
import { useText } from "../organizations/language";
type Location = { id: string; name: string };
type Receipt = {
  state: "preview" | "none" | "queued" | "running" | "failed" | "complete";
  ticket?: string;
  revision?: string;
  services?: string[];
};
function worker<T>(request: Record<string, unknown>) {
  return invoke<T>("jobs_control", { action: { kind: "worker", request } });
}
export function Compose({
  organization,
  initialRecipe,
  canExecute = true,
}: { organization: string; initialRecipe?: string; canExecute?: boolean }) {
  const t = useText();
  const [hosts, setHosts] = useState<Location[] | null>(null);
  const [location, choose] = useState("");
  const [recipes, setRecipes] = useState<string[] | null>(null);
  const [recipe, setRecipe] = useState("");
  const [reply, setReply] = useState<Receipt | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await task();
      },
      async (e) => {
        setReply(null);
        setError(String(e));
      },
      async () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  async function loadRecipes(at: string) {
    setRecipes(null);
    setRecipe("");
    if (!at) return;
    const answer = await worker<{ recipes: string[] }>({
      kind: "run",
      organization,
      location: at,
      input: { kind: "composeRecipes", organization },
    });
    setRecipes(answer.recipes);
    setRecipe(
      initialRecipe && answer.recipes.includes(initialRecipe)
        ? initialRecipe
        : (answer.recipes[0] ?? ""),
    );
  }
  async function open() {
    await run(async () => {
      const rows = (await worker<Location[]>({ kind: "locations", organization })).filter(
        (x) => x.id !== "mac",
      );
      setHosts(rows);
      choose(rows[0]?.id ?? "");
      setReply(null);
      await loadRecipes(rows[0]?.id ?? "");
    });
  }
  async function action(kind: "composePreview" | "composeStatus" | "composeCommit") {
    await run(async () => {
      const answer = await worker<Receipt>({
        kind: "run",
        organization,
        location,
        input: {
          kind,
          organization,
          recipe,
          ...(kind === "composeCommit" ? { ticket: reply?.ticket } : {}),
        },
      });
      setReply(answer);
    });
  }
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <Button disabled={busy} variant="outline" onClick={() => void open()}>
        {t("Compose servers", "Compose 클라우드 서버")}
      </Button>
      {hosts &&
        (!hosts.length ? (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              "Connect a cloud server in Settings → Cloud server.",
              "설정 → 클라우드 서버에서 클라우드 서버를 연결하세요.",
            )}
          </p>
        ) : (
          <>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {t("Deployment worker", "배포 워커")}
              <Select
                label={t("Deployment worker", "배포 워커")}
                disabled={busy}
                value={location}
                onValueChange={(next) => {
                  choose(next);
                  setReply(null);
                  void run(() => loadRecipes(next));
                }}
                options={hosts.map((row) => ({ value: row.id, label: row.name }))}
              />
            </Label>
            {recipes && !recipes.length ? (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {t(
                  "Register a recipe on this server first:",
                  "이 클라우드 서버에 먼저 레시피를 등록하세요:",
                )}{" "}
                <code>{`t2e-worker link-compose ${organization} RECIPE /absolute/path/compose.yaml`}</code>
              </p>
            ) : (
              recipes && (
                <>
                  <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
                    {t("Server recipe", "클라우드 서버 레시피")}
                    <Select
                      label={t("Server recipe", "클라우드 서버 레시피")}
                      disabled={busy}
                      value={recipe}
                      onValueChange={(next) => {
                        setRecipe(next);
                        setReply(null);
                      }}
                      options={recipes.map((name) => ({ value: name, label: name }))}
                    />
                  </Label>
                  <Button disabled={busy} onClick={() => void action("composePreview")}>
                    {t("Preview Compose deployment", "Compose 배포 미리보기")}
                  </Button>
                  <Button disabled={busy} onClick={() => void action("composeStatus")}>
                    {t("Refresh Compose receipt", "Compose 배포 결과 새로고침")}
                  </Button>
                </>
              )
            )}
            {reply && (
              <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
                <legend className="px-1 text-[13px] font-medium">
                  {hosts.find((h) => h.id === location)?.name} · {recipe}
                </legend>
                <output className="text-[13px] text-muted-foreground">{reply.state}</output>
                {reply.revision && <code>{reply.revision}</code>}
                {Boolean(reply.services?.length) && (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {reply.services?.join(", ")}
                  </p>
                )}
                {reply.state === "failed" && (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {t(
                      "Check the recipe and Docker on this server, then review the current configuration.",
                      "클라우드 서버의 레시피와 Docker를 확인한 뒤 현재 설정을 다시 검토하세요.",
                    )}
                  </p>
                )}
                {reply.state === "preview" && (
                  <>
                    <Button
                      disabled={busy || !canExecute}
                      onClick={() => void action("composeCommit")}
                    >
                      {t("Confirm Compose deployment", "Compose 배포 승인")}
                    </Button>
                    <Button disabled={busy} onClick={() => setReply(null)}>
                      {t("Cancel Compose deployment", "Compose 배포 취소")}
                    </Button>
                  </>
                )}
              </fieldset>
            )}
          </>
        ))}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
