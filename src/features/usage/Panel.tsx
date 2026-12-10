import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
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
  useEffect(() => {
    let active = true;
    void call(org, { kind: "list" })
      .then((v) => {
        if (active) setRows(v);
      })
      .catch((e) => {
        if (active) report(String(e));
      });
    return () => {
      active = false;
    };
  }, [org]);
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
        report(String(e));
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
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  const item = items.find((i) => i.id === id);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Service balances", "서비스 잔액")}</CardTitle>
      </CardHeader>
      <CardContent>
        {!rows.length && <p>{t("No balances recorded.", "기록된 잔액이 없어요.")}</p>}
        <ul>
          {rows.map((r) => (
            <li key={r.service}>
              <strong>{r.service}</strong> · {r.value} {r.unit} ·{" "}
              {r.binding
                ? t("Read connector linked", "읽기 커넥터 연결됨")
                : t("Manual record", "직접 기록")}{" "}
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
          onSubmit={(e) => {
            e.preventDefault();
            void edit({ kind: "record", service, value: amount, unit });
          }}
        >
          <Label>
            {t("Service", "서비스")}
            <Input
              required
              maxLength={100}
              value={service}
              onChange={(e) => setService(e.target.value)}
            />
          </Label>
          <Label>
            {t("Amount", "금액")}
            <Input
              required
              type="number"
              step="any"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Label>
          <Label>
            {t("Unit", "단위")}
            <Input required maxLength={24} value={unit} onChange={(e) => setUnit(e.target.value)} />
          </Label>
          <Button type="submit" disabled={busy}>
            {t("Save balance", "잔액 저장")}
          </Button>
        </form>
        {link && (
          <form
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
            <h3>{link}</h3>
            <Label>
              {t("Balance connector", "잔액 커넥터")}
              <Select
                required
                value={id}
                onChange={(e) => {
                  setId(e.target.value);
                  setAction("");
                  setAccount("");
                }}
              >
                <option value="">{t("Choose connector", "커넥터 선택")}</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.bundle.manifest.name}
                  </option>
                ))}
              </Select>
            </Label>
            <Label>
              {t("Read action", "조회 동작")}
              <Select required value={action} onChange={(e) => setAction(e.target.value)}>
                <option value="">{t("Choose action", "동작 선택")}</option>
                {item?.bundle.manifest.actions
                  ?.filter((a) => a.operation === "read")
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
              </Select>
            </Label>
            {item?.bundle.manifest.requiresAuth && (
              <Label>
                {t("Account", "계정")}
                <Select value={account} onChange={(e) => setAccount(e.target.value)}>
                  <option value="">{t("Organization default", "조직 기본값")}</option>
                  {directory?.accounts
                    .filter(
                      (a) =>
                        !a.archived &&
                        !a.needsReconnect &&
                        a.scope.includes(org) &&
                        a.service === id,
                    )
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                </Select>
              </Label>
            )}
            <Label>
              {t("JSON pointer to amount", "금액 JSON 포인터")}
              <Input value={pointer} onChange={(e) => setPointer(e.target.value)} />
            </Label>
            <Button disabled={busy || !item || !action} type="submit">
              {t("Save source", "조회 연결 저장")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setLink("")}>
              {t("Cancel", "취소")}
            </Button>
          </form>
        )}
        {error && <p role="alert">{error}</p>}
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
    <section>
      <h2>{ko ? "사용량" : "Usage"}</h2>
      <Tokens language={language} />
      <Label>
        {ko ? "사용량 조직" : "Usage organization"}
        <Select value={org} onChange={(e) => setChosen(e.target.value)}>
          <option value="">{ko ? "조직 선택" : "Choose organization"}</option>
          {directory?.organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Label>
      {org && <Balances key={org} org={org} language={language} />}
    </section>
  );
}
