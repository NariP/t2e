import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import manifest from "../../../addons/deployment-dashboard/artifact.json";
import doc from "../../../addons/deployment-dashboard/panels/deployments.json";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { reviewedAddon } from "../artifacts/reviewed";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import { selectConnectorKey } from "../organizations/connector-keys";
import { useText } from "../organizations/language";
import { useDirectory } from "../organizations/store";
import { PhoneApprovalRequest } from "../remote/PhoneApprovalRequest";
import { type Row, type Service, deploymentConnector, services } from "./connectors";

import { Compose } from "./Compose";

export const isDeployments = reviewedAddon(manifest, { "panels/deployments.json": doc });
export function DeploymentsPanel() {
  const { directory } = useDirectory();
  const t = useText();
  const [chosen, choose] = useState("");
  const org =
    directory?.organizations.find((o) => o.id === (chosen || directory.current))?.id ?? "";
  return (
    <>
      <Label>
        {t("Deployment organization", "배포 조직")}
        <Select disabled={!directory} value={org} onChange={(e) => choose(e.target.value)}>
          <option value="">{t("Choose organization", "조직 선택")}</option>
          {directory?.organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      </Label>
      {org && <Dashboard key={org} org={org} />}
    </>
  );
}
type Snapshot = { rows: Row[]; account: string; error?: string };
function Dashboard({ org }: { org: string }) {
  const t = useText();
  const [items, setItems] = useState<Artifact[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [service, setService] = useState<Service>("run");
  const [target, setTarget] = useState("");
  const [region, setRegion] = useState("");
  const [snap, setSnap] = useState<Record<string, Snapshot>>({});
  const [review, setReview] = useState<{
    item: Artifact;
    row: Row;
    op: string;
    account: string;
  } | null>(null);
  const [branch, setBranch] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let live = true;
    library
      .list({ organization: org })
      .then((all) => {
        if (live) {
          setItems(all.filter((a) => a.bundle.manifest.provider === "deployment"));
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  async function work(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setReceipt("");
    await attempt(
      async () => {
        await fn();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
        lock.current = false;
      },
    );
  }
  async function bound(item: Artifact) {
    const origin = item.bundle.manifest.baseUrl ?? "";
    const key = await selectConnectorKey(item.id, org, origin, true);
    if (key.kind !== "ready")
      throw Error(
        t(
          "Select an authorized account for this connection.",
          "이 연결에서 사용할 계정을 선택하세요.",
        ),
      );
    return key.id;
  }
  function request<T>(item: Artifact, action: string, body: unknown, account: string) {
    return invoke<T>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        body,
        context: { organization: org },
        mode: "ask",
        account,
        confirmed: true,
        requestId: crypto.randomUUID(),
      },
    });
  }
  async function refresh() {
    await work(async () => {
      setReview(null);
      const results = await Promise.all(
        items.map(async (item): Promise<[string, Snapshot]> => {
          try {
            const account = await bound(item);
            return [
              item.id,
              { rows: await request<Row[]>(item, "status", null, account), account },
            ];
          } catch (e) {
            return [item.id, { rows: [], account: "", error: String(e) }];
          }
        }),
      );
      setSnap(Object.fromEntries(results));
    });
  }
  return (
    <div>
      <Compose organization={org} />
      <Label>
        {t("Deployment service", "배포 서비스")}
        <Select value={service} onChange={(e) => setService(e.target.value as Service)}>
          {Object.entries(services).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
      </Label>
      <Label>
        {t("Project, repository or resource ID", "프로젝트·저장소·리소스 ID")}
        <Input value={target} onChange={(e) => setTarget(e.target.value)} />
      </Label>
      {["run", "build", "pipeline", "oci"].includes(service) && (
        <Label>
          {t("Region", "리전")}
          <Input value={region} onChange={(e) => setRegion(e.target.value)} />
        </Label>
      )}
      <Button
        disabled={busy || !target.trim()}
        onClick={() =>
          void work(async () => {
            const bundle = deploymentConnector(service, target, region);
            const existing = items.find(
              (i) =>
                i.bundle.manifest.name === bundle.manifest.name &&
                i.bundle.manifest.baseUrl === bundle.manifest.baseUrl &&
                i.bundle.manifest.actions?.[0]?.path === bundle.manifest.actions?.[0]?.path,
            );
            if (existing)
              throw Error(
                t("This deployment target is already connected.", "이미 연결된 배포 대상이에요."),
              );
            const row = await library.create(bundle, { organization: org }, crypto.randomUUID());
            setItems((arr) => [...arr, row]);
            setTarget("");
          })
        }
      >
        {t("Register deployment connection", "배포 연결 등록")}
      </Button>
      <Button disabled={busy || !loaded || !items.length} onClick={() => void refresh()}>
        {t("Refresh deployment status", "배포 상태 새로고침")}
      </Button>
      {items.map((item) => (
        <section key={item.id}>
          <h3>{item.bundle.manifest.name}</h3>
          <ConnectorKeySettings
            organization={org}
            connectorId={item.id}
            origin={item.bundle.manifest.baseUrl ?? ""}
          />
          {item.bundle.manifest.baseUrl?.endsWith(".oraclecloud.com") && (
            <p>
              {t(
                "Use an account whose secret is the name of your signed-in Oracle CLI profile.",
                "비밀 값에 로그인한 Oracle CLI 프로필 이름을 저장한 계정을 연결하세요.",
              )}
            </p>
          )}
          {snap[item.id]?.error && <p role="alert">{snap[item.id].error}</p>}
          {snap[item.id]?.rows.map((row, i) => (
            <article key={`${row.id}-${row.environment ?? ""}-${i}`}>
              <h4>{row.title}</h4>
              <p>
                {row.state} · {row.id}
              </p>
              {row.actions.map((op) => (
                <Button
                  key={op}
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    setReview({ item, row, op, account: snap[item.id].account });
                    setBranch("");
                    setReceipt("");
                    setError("");
                  }}
                >
                  {t(`Review ${op} · ${row.title}`, `${op} 검토 · ${row.title}`)}
                </Button>
              ))}
            </article>
          ))}
        </section>
      ))}
      {review && (
        <fieldset>
          <legend>
            {review.op} · {review.row.title}
          </legend>
          <p>
            {review.item.bundle.manifest.name} · {review.row.id} · {review.row.state}
          </p>
          {review.row.version && <code>{review.row.version}</code>}
          {review.op === "approve-environment" &&
            review.row.state === "waiting" &&
            review.row.version &&
            review.row.environment && (
              <PhoneApprovalRequest
                organization={org}
                connectorId={review.item.id}
                revision={review.item.revision}
                account={review.account}
                runId={review.row.id}
                version={review.row.version}
                environment={review.row.environment}
                language={document.documentElement.lang === "ko" ? "ko" : "en"}
              />
            )}
          {review.op === "dispatch" && (
            <Label>
              {t("Workflow branch or tag", "워크플로 브랜치 또는 태그")}
              <Input value={branch} onChange={(e) => setBranch(e.target.value)} />
            </Label>
          )}
          {review.op === "promote" && (
            <p>{t("This changes the production deployment.", "프로덕션 배포를 변경해요.")}</p>
          )}
          <Button
            disabled={busy || (review.op === "dispatch" && !branch.trim())}
            onClick={() =>
              void work(async () => {
                setReview(null);
                const account = await bound(review.item);
                if (account !== review.account)
                  throw Error(
                    t(
                      "The account changed. Refresh the dashboard and review again.",
                      "계정이 바뀌었어요. 새로고침 후 다시 검토하세요.",
                    ),
                  );
                await request(
                  review.item,
                  review.op,
                  {
                    id: review.row.id,
                    version: review.row.version,
                    project: review.row.project,
                    environment: review.row.environment,
                    branch,
                  },
                  account,
                );
                setReceipt(t(`Completed ${review.op}`, `${review.op} 완료`));
              })
            }
          >
            {t(`Confirm ${review.op}`, `${review.op} 확인`)}
          </Button>
          <Button disabled={busy} variant="ghost" onClick={() => setReview(null)}>
            {t("Cancel release", "배포 취소")}
          </Button>
        </fieldset>
      )}
      {receipt && <output>{receipt}</output>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
