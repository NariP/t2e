import type { Action, Bundle } from "../artifacts/author.ts";
export const services = {
  run: "Google Cloud Run",
  compute: "Google Compute Engine",
  build: "Google Cloud Build",
  actions: "GitHub Actions",
  vercel: "Vercel",
  oci: "Oracle VM",
  pipeline: "Oracle DevOps",
};
export type Service = keyof typeof services;
const atom = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,126}$/;
export function deploymentConnector(kind: Service, target: string, region: string): Bundle {
  const t = target.trim();
  const area = region.trim();
  if (
    (kind === "actions"
      ? !/^[\w-]+\/[\w.-]+$/.test(t) || t.split("/").some((p) => !atom.test(p))
      : !atom.test(t)) ||
    (["run", "build", "oci", "pipeline"].includes(kind) && !/^[a-z][a-z0-9-]{1,48}$/.test(area))
  )
    throw Error("Enter the service target and region.");
  const gcp = `/v1/projects/${t}/locations/${area}/builds`;
  const specs: Record<Service, [string, string, string[]]> = {
    run: ["https://run.googleapis.com", `/v2/projects/${t}/locations/${area}/services`, []],
    compute: [
      "https://compute.googleapis.com",
      `/compute/v1/projects/${t}/aggregated/instances`,
      [],
    ],
    build: ["https://cloudbuild.googleapis.com", gcp, ["approve", "reject"]],
    actions: [
      "https://api.github.com",
      `/repos/${t}/actions`,
      ["dispatch", "approve-environment", "reject-environment"],
    ],
    vercel: ["https://api.vercel.com", `/v9/projects/${t}`, ["redeploy", "promote"]],
    oci: [`https://iaas.${area}.oraclecloud.com`, `/20160918/instances/${t}`, []],
    pipeline: [
      `https://devops.${area}.oci.oraclecloud.com`,
      `/20210630/deployPipelines/${t}`,
      ["release"],
    ],
  };
  const [baseUrl, path, writes] = specs[kind];
  const actions: Action[] = [
    { id: "status", title: `Read ${services[kind]} status`, operation: "read", path },
    ...writes.map((id) => ({ id, title: id, operation: "create" as const, path })),
  ];
  return {
    manifest: {
      schemaVersion: 1,
      packageId: `deploy-${kind}`,
      name: `${services[kind]} · ${t}`,
      version: "1.0.0",
      kind: "connector",
      provider: "deployment",
      baseUrl,
      requiresAuth: true,
      actions,
    },
    files: {},
  };
}
export interface Row {
  id: string;
  title: string;
  state: string;
  actions: string[];
  version?: string;
  name?: string;
  project?: string;
  run?: string;
  environment?: number;
  branch?: string;
}
