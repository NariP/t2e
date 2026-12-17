import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select } from "@/components/ui/select";
import { clearFailure, notifyFailure } from "@/components/ui/toast";
import { attempt } from "@/lib/attempt";
import { hidesOrg, useHide } from "@/lib/hide-mode";
import { invoke } from "@tauri-apps/api/core";
import { Filter } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import type { Language } from "../onboarding/model";
import { useDirectory } from "../organizations/store";

type Source = {
  connector: string;
  revision: number;
  action: string;
  account: string | null;
  pointer: string;
};
type Balance = { service: string; value: string; unit: string; binding: Source | null };
type BalanceEntry = {
  orgId: string;
  orgName: string;
  orgColor: string;
  row: Balance;
};
type LinkTarget = { orgId: string; service: string };

const call = (organization: string, action: Record<string, unknown>) =>
  invoke<Balance[]>("usage_balances", { organization, action });

export function Balances({ org = "all", language }: { org?: string; language: Language }) {
  const ko = language === "ko";
  const t = (en: string, kr: string) => (ko ? kr : en);
  const { directory } = useDirectory();
  const hide = useHide();
  const visibleOrgs = useMemo(
    () => (directory?.organizations ?? []).filter((o) => !hidesOrg(hide, o.id)),
    [directory, hide],
  );
  const [entries, setEntries] = useState<BalanceEntry[]>([]);
  const [filter, setFilter] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [addOrg, setAddOrg] = useState("");
  const [items, setItems] = useState<Artifact[]>([]);
  const [service, setService] = useState("");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState("USD");
  const [link, setLink] = useState<LinkTarget | null>(null);
  const [id, setId] = useState("");
  const [action, setAction] = useState("");
  const [pointer, setPointer] = useState("/balance");
  const [account, setAccount] = useState("");
  const [busy, work] = useState(false);
  const [error, report] = useState<unknown>(null);
  const loadFailed = t("Could not load balances.", "잔액을 불러오지 못했어요.");
  const updateFailed = t("Could not update the balance.", "잔액을 바꾸지 못했어요.");

  useEffect(() => {
    if (!visibleOrgs.length) {
      setEntries([]);
      return;
    }
    let active = true;
    void Promise.all(
      visibleOrgs.map(async (o) => ({
        orgId: o.id,
        orgName: o.name,
        orgColor: o.color,
        rows: await call(o.id, { kind: "list" }),
      })),
    )
      .then((groups) => {
        if (!active) return;
        setEntries(
          groups.flatMap((g) =>
            g.rows.map((row) => ({
              orgId: g.orgId,
              orgName: g.orgName,
              orgColor: g.orgColor,
              row,
            })),
          ),
        );
        clearFailure("usage-balances-load");
      })
      .catch((cause) => {
        if (!active) return;
        report(cause);
        notifyFailure("usage-balances-load", cause, loadFailed);
      });
    return () => {
      active = false;
    };
  }, [visibleOrgs, loadFailed]);

  const selectedOrgs = useMemo(() => {
    const raw = filter ?? (org !== "all" ? [org] : []);
    return raw.filter((orgId) => visibleOrgs.some((o) => o.id === orgId));
  }, [filter, org, visibleOrgs]);

  const shownEntries = useMemo(
    () =>
      selectedOrgs.length > 0
        ? entries.filter((entry) => selectedOrgs.includes(entry.orgId))
        : entries,
    [entries, selectedOrgs],
  );

  const defaultAddOrg =
    (selectedOrgs.length === 1 ? selectedOrgs[0] : undefined) ??
    (org !== "all" ? org : undefined) ??
    directory?.current ??
    visibleOrgs[0]?.id ??
    "";
  const targetOrg = visibleOrgs.some((o) => o.id === addOrg) ? addOrg : defaultAddOrg;

  async function edit(orgId: string, data: Record<string, unknown>) {
    if (busy || !orgId) return;
    work(true);
    report(null);
    clearFailure("usage-balances-action");
    await attempt(
      async () => {
        const nextRows = await call(orgId, data);
        setEntries((prev) => {
          const byOrg = new Map<string, Balance[]>();
          for (const entry of prev) {
            const list = byOrg.get(entry.orgId) ?? [];
            list.push(entry.row);
            byOrg.set(entry.orgId, list);
          }
          byOrg.set(orgId, nextRows);
          return visibleOrgs.flatMap((o) =>
            (byOrg.get(o.id) ?? []).map((row) => ({
              orgId: o.id,
              orgName: o.name,
              orgColor: o.color,
              row,
            })),
          );
        });
        setLink(null);
        if (data.kind === "record") {
          setService("");
          setAmount("");
          setAdding(false);
        }
      },
      async (cause) => {
        report(cause);
        notifyFailure("usage-balances-action", cause, updateFailed);
      },
      async () => {
        work(false);
      },
    );
  }

  async function choose(entry: BalanceEntry) {
    work(true);
    report(null);
    clearFailure("usage-balances-action");
    await attempt(
      async () => {
        setItems(
          (await library.list({ organization: entry.orgId })).filter(
            (i) =>
              i.bundle.manifest.kind === "connector" &&
              i.bundle.manifest.actions?.some((a) => a.operation === "read"),
          ),
        );
        setLink({ orgId: entry.orgId, service: entry.row.service });
        setId(entry.row.binding?.connector || "");
        setAction(entry.row.binding?.action || "");
        setAccount(entry.row.binding?.account || "");
        setPointer(entry.row.binding?.pointer ?? "/balance");
      },
      async (cause) => {
        report(cause);
        notifyFailure("usage-balances-action", cause, updateFailed);
      },
      async () => {
        work(false);
      },
    );
  }

  const item = items.find((i) => i.id === id);
  const boundService = link
    ? directory?.connectorBindings?.find(
        (b) => b.connectorId === id && b.organization === link.orgId,
      )?.service
    : undefined;

  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{t("API service usage", "API 서비스 사용량")}</CardTitle>
        {visibleOrgs.length > 0 && (
          <CardAction>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t("Filter organizations", "조직 필터")}
                >
                  <Filter size={14} aria-hidden="true" />
                  {selectedOrgs.length > 0 && (
                    <Badge variant="secondary">{selectedOrgs.length}</Badge>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="z-50 flex flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-md"
                align="end"
                sideOffset={6}
              >
                {visibleOrgs.map((o) => {
                  const checked = selectedOrgs.includes(o.id);
                  return (
                    <Checkbox
                      key={o.id}
                      checked={checked}
                      onChange={(next) => {
                        setFilter(
                          next
                            ? [...selectedOrgs, o.id]
                            : selectedOrgs.filter((orgId) => orgId !== o.id),
                        );
                      }}
                    >
                      {o.name}
                    </Checkbox>
                  );
                })}
              </PopoverContent>
            </Popover>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-5 px-5">
        {!shownEntries.length && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t("No balances recorded.", "기록된 잔액이 없어요.")}
          </p>
        )}
        <ul className="flex flex-col divide-y divide-border empty:hidden">
          {shownEntries.map((entry) => {
            const r = entry.row;
            return (
              <li
                key={`${entry.orgId}:${r.service}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: entry.orgColor }}
                    />
                    {entry.orgName}
                  </Badge>
                  <span className="min-w-0">
                    <strong className="font-semibold">{r.service}</strong> · {r.value} {r.unit} ·{" "}
                    <span className="text-muted-foreground">
                      {r.binding
                        ? t("Read connector linked", "읽기 커넥터 연결됨")
                        : t("Manual record", "직접 기록")}
                    </span>
                  </span>
                </div>{" "}
                <Button variant="outline" disabled={busy} onClick={() => void choose(entry)}>
                  {t(`Connect ${r.service}`, `${r.service} 연결`)}
                </Button>
                {r.binding && (
                  <>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void edit(entry.orgId, { kind: "refresh", service: r.service })
                      }
                    >
                      {t("Read balance", "잔액 조회")}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void edit(entry.orgId, { kind: "disconnect", service: r.service })
                      }
                    >
                      {t("Disconnect source", "조회 연결 해제")}
                    </Button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {!adding ? (
          <div>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !targetOrg}
              onClick={() => setAdding(true)}
            >
              {t("Add manually", "직접 추가하기")}
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-3 rounded-lg border border-border p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void edit(targetOrg, { kind: "record", service, value: amount, unit });
            }}
          >
            <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)]">
              {visibleOrgs.length > 1 && (
                <Label className="flex flex-col gap-1.5 text-[13px] font-medium sm:col-span-3">
                  {t("Organization", "조직")}
                  <Select
                    label={t("Organization", "조직")}
                    value={targetOrg}
                    onValueChange={setAddOrg}
                    options={visibleOrgs.map((o) => ({ value: o.id, label: o.name }))}
                  />
                </Label>
              )}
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
                <Input
                  required
                  maxLength={24}
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                />
              </Label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy || !targetOrg}>
                {t("Save balance", "잔액 저장")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setAdding(false)}
              >
                {t("Cancel", "취소")}
              </Button>
            </div>
          </form>
        )}
        {link && (
          <form
            className="flex flex-col gap-3 rounded-lg border border-border p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (item)
                void edit(link.orgId, {
                  kind: "connect",
                  service: link.service,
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
            <h3 className="text-sm font-semibold">{link.service}</h3>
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
                          a.scope.includes(link.orgId) &&
                          (!boundService || a.service === boundService),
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
              <Button type="button" variant="ghost" onClick={() => setLink(null)}>
                {t("Cancel", "취소")}
              </Button>
            </div>
          </form>
        )}
        {error != null && <ErrorLine error={error} failed={updateFailed} />}
      </CardContent>
    </Card>
  );
}
