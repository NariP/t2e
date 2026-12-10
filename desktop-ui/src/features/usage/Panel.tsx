import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { attempt } from "../attempt";
import type { Language } from "../onboarding/model";
import { useDirectory } from "../organizations/store";
import { Tokens } from "./Tokens";

type Source = {
  connector: string;
  revision: number;
  action: string;
  account: string | null;
  pointer: string;
};
type Balance = { service: string; value: string; unit: string; binding: Source | null };
const call = (organization: string, action: Record<string, unknown>) =>
  invoke<Balance[]>("usage_balances", { organization, action });
export function Balances({ org, language }: { org: string; language: Language }) {
  const ko = language === "ko";
  const t = (en: string, kr: string) => (ko ? kr : en);
  const { directory } = useDirectory();
  const [rows, setRows] = useState<Balance[]>([]);
  const [items, setItems] = useState<Artifact[]>([]);
  const [service, setService] = useState("");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState("USD");
  const [link, setLink] = useState("");
  const [id, setId] = useState("");
  const [action, setAction] = useState("");
  const [pointer, setPointer] = useState("/balance");
  const [account, setAccount] = useState("");
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  const loadFailed = t("Could not load balances.", "잔액을 불러오지 못했어요.");
  useEffect(() => {
    let active = true;
    void call(org, { kind: "list" })
      .then((v) => {
        if (active) setRows(v);
      })
      .catch((e) => {
        if (active) report(errorMessage(e, loadFailed));
      });
    return () => {
      active = false;
    };
  }, [org, loadFailed]);
  async function edit(data: Record<string, unknown>) {
    if (busy) return;
    work(true);
    report("");
    await attempt(
      async () => {
        setRows(await call(org, data));
        setLink("");
      },
      async (e) => {
        report(errorMessage(e, t("Could not update the balance.", "잔액을 바꾸지 못했어요.")));
      },
      async () => {
        work(false);
      },
    );
  }
  async function choose(row: Balance) {
    work(true);
    report("");
    await attempt(
      async () => {
        setItems(
          (await library.list({ organization: org })).filter(
            (i) =>
              i.bundle.manifest.kind === "connector" &&
              i.bundle.manifest.actions?.some((a) => a.operation === "read"),
          ),
        );
        setLink(row.service);
        setId(row.binding?.connector || "");
        setAction(row.binding?.action || "");
        setAccount(row.binding?.account || "");
        setPointer(row.binding?.pointer ?? "/balance");
      },
      async (e) => {
        report(errorMessage(e, t("Could not update the balance.", "잔액을 바꾸지 못했어요.")));
      },
      async () => {
        work(false);
      },
    );
  }
  const item = items.find((i) => i.id === id);
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{t("Service balances", "서비스 잔액")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col px-5 gap-5">
        {!rows.length && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("No balances recorded.", "기록된 잔액이 없어요.")}
          </p>
        )}
        <ul className="flex flex-col divide-y divide-border empty:hidden">
          {rows.map((r) => (
            <li
              key={r.service}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm first:pt-0 last:pb-0"
            >
              <span className="min-w-0 flex-1">
                <strong className="font-semibold">{r.service}</strong> · {r.value} {r.unit} ·{" "}
                <span className="text-muted-foreground">
                  {r.binding
                    ? t("Read connector linked", "읽기 커넥터 연결됨")
                    : t("Manual record", "직접 기록")}
                </span>
              </span>{" "}
              <Button variant="outline" disabled={busy} onClick={() => void choose(r)}>
                {t(`Connect ${r.service}`, `${r.service} 연결`)}
              </Button>
              {r.binding && (
                <>
                  <Button
                    disabled={busy}
                    onClick={() => void edit({ kind: "refresh", service: r.service })}
                  >
                    {t("Read balance", "잔액 조회")}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void edit({ kind: "disconnect", service: r.service })}
                  >
                    {t("Disconnect source", "조회 연결 해제")}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
        <form
          className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            void edit({ kind: "record", service, value: amount, unit });
          }}
        >
          <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
            {t("Service", "서비스")}
            <Input
              required
              maxLength={100}
              value={service}
              onChange={(e) => setService(e.target.value)}
            />
          </Label>
          <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
            {t("Amount", "금액")}
            <Input
              required
              type="number"
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Label>
          <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
            {t("Unit", "단위")}
            <Input required maxLength={24} value={unit} onChange={(e) => setUnit(e.target.value)} />
          </Label>
          <Button type="submit" disabled={busy}>
            {t("Save balance", "잔액 저장")}
          </Button>
        </form>
        {link && (
          <form
            className="flex flex-col gap-3 rounded-lg border border-border p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (item)
                void edit({
                  kind: "connect",
                  service: link,
                  binding: {
                    connector: id,
                    revision: item.revision,
                    action,
                    pointer,
                    account: account || null,
                  },
                });
            }}
          >
            <h3 className="text-sm font-semibold">{link}</h3>
            <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
              {t("Balance connector", "잔액 커넥터")}
              <Select
                required
                label={t("Balance connector", "잔액 커넥터")}
                value={id}
                onValueChange={(next) => {
                  setId(next);
                  setAction("");
                  setAccount("");
                }}
                options={[
                  { value: "", label: t("Choose connector", "커넥터 선택") },
                  ...items.map((i) => ({ value: i.id, label: i.bundle.manifest.name })),
                ]}
              />
            </Label>
            <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
              {t("Read action", "조회 동작")}
              <Select
                required
                label={t("Read action", "조회 동작")}
                value={action}
                onValueChange={setAction}
                options={[
                  { value: "", label: t("Choose action", "동작 선택") },
                  ...(item?.bundle.manifest.actions
                    ?.filter((a) => a.operation === "read")
                    .map((a) => ({ value: a.id, label: a.title })) ?? []),
                ]}
              />
            </Label>
            {item?.bundle.manifest.requiresAuth && (
              <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
                {t("Account", "계정")}
                <Select
                  label={t("Account", "계정")}
                  value={account}
                  onValueChange={setAccount}
                  options={[
                    { value: "", label: t("Organization default", "조직 기본값") },
                    ...(directory?.accounts
                      .filter(
                        (a) =>
                          !a.archived &&
                          !a.needsReconnect &&
                          a.scope.includes(org) &&
                          a.service === id,
                      )
                      .map((a) => ({ value: a.id, label: a.label })) ?? []),
                  ]}
                />
              </Label>
            )}
            <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
              {t("JSON pointer to amount", "금액 JSON 포인터")}
              <Input value={pointer} onChange={(e) => setPointer(e.target.value)} />
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy || !item || !action} type="submit">
                {t("Save source", "조회 연결 저장")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setLink("")}>
                {t("Cancel", "취소")}
              </Button>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
export function UsagePanel({ language }: { language: Language }) {
  const { directory } = useDirectory();
  const [chosen, setChosen] = useState("");
  const org =
    directory?.organizations.find((o) => o.id === (chosen || directory.current))?.id || "";
  const ko = language === "ko";
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-base font-semibold">{ko ? "사용량" : "Usage"}</h2>
      <Tokens language={language} />
      <Label className="flex flex-col gap-1.5 text-[13px] font-medium">
        {ko ? "사용량 조직" : "Usage organization"}
        <Select
          label={ko ? "사용량 조직" : "Usage organization"}
          value={org}
          onValueChange={setChosen}
          options={[
            { value: "", label: ko ? "조직 선택" : "Choose organization" },
            ...(directory?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []),
          ]}
        />
      </Label>
      {org && <Balances key={org} org={org} language={language} />}
    </section>
  );
}
