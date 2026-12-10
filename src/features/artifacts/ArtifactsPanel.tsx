import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { InquirySettings } from "../inbox/InquirySettings";
import { EventAddon } from "../jobs/EventAddon";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import type { Organization } from "../organizations/policy";
import { PanelOrganization, selectOrganization, useDirectory } from "../organizations/store";
import { type Project, query as workspaceQuery } from "../workspace/api";
import { ConnectorActions } from "./ConnectorActions";
import { GoogleAccount } from "./GoogleAccount";
import { McpPanel } from "./McpPanel";
import { MixpanelAccount } from "./MixpanelAccount";
import { ArtifactPreview } from "./Preview";
import { ResourceList } from "./ResourceList";
import { ScriptRunner } from "./ScriptRunner";
import { ServiceWebTool } from "./ServiceWebTool";
import { SkillDeliverySettings } from "./SkillDeliverySettings";
import { TelegramAccount } from "./TelegramAccount";
import {
  type Artifact,
  type ArtifactContext,
  type Bundle,
  type Kind,
  type ServiceId,
  serviceBundle,
  serviceNames,
  template,
} from "./author";
import { recommendedList, reviewedPackage } from "./client";
import { type Catalog, type SourcePreview, library, marketList, marketPackage } from "./client";
import { scheduleArtifact } from "./schedule";

type Review = { bundle: Bundle; id: string; item?: Artifact; source?: SourcePreview };
function ArtifactWorkspace({
  organization,
  organizations,
  onOrganization,
  ko,
  initialService,
}: {
  organization: string | null;
  organizations: Organization[];
  onOrganization: (id: string | null) => Promise<void>;
  ko: boolean;
  initialService?: ServiceId;
}) {
  const [items, setItems] = useState<Artifact[]>([]);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Artifact>();
  const [draft, setDraft] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("connector");
  const [showMcp, setShowMcp] = useState(false);
  const [region, setRegion] = useState<"us" | "eu" | "in">("us");
  const [service, setService] = useState<ServiceId>(
    () =>
      initialService ??
      (window.location.hash.endsWith("?open=gmail") ? "googleGmail" : "googleCalendar"),
  );
  const [catalogUrl, setCatalogUrl] = useState("");
  const [recommended, setRecommended] = useState<Catalog>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [viewProject, setViewProject] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [sourceUrl, setSourceUrl] = useState("");
  const [review, setReview] = useState<Review>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState(false);
  const [grants, setGrants] = useState<ArtifactContext[]>([]);
  const [target, setTarget] = useState("");
  const [project, setProject] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const lock = useRef(false);
  const visibleItems = items.filter(
    (row) => !row.owner || organizations.some((o) => o.id === row.owner),
  );
  const item = visibleItems.find((i) => i.id === selected);
  const context: ArtifactContext | null = organization
    ? { organization, project: viewProject || undefined }
    : null;
  useEffect(() => {
    let live = true;
    workspaceQuery<Project[]>({ kind: "projects" }).then(
      (rows) => {
        if (live) setProjects(rows);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    library.list(organization ? { organization, project: viewProject || undefined } : null).then(
      (rows) => {
        if (active) setItems(rows);
      },
      (e) => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [organization, viewProject]);
  async function perform(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    await attempt(
      async () => {
        await action();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        lock.current = false;
        setBusy(false);
      },
    );
  }
  function clearEditors() {
    setEdit(undefined);
    setReview(undefined);
    setDraft(null);
    setShare(false);
  }
  function editBundle(bundle: Bundle, existing?: Artifact) {
    clearEditors();
    setEdit(existing);
    setSelected(existing?.id ?? null);
    setDraft(JSON.stringify(bundle, null, 2));
  }
  async function fromFile(file: File) {
    if (file.size > 1_000_000) throw Error("The definition exceeds 1 MB.");
    const parsed = JSON.parse(await file.text());
    const bundle = await library.preview(
      parsed.manifest ? parsed : { manifest: parsed, files: {} },
    );
    clearEditors();
    setSelected(null);
    setReview({ bundle, id: crypto.randomUUID() });
  }
  async function previewSource(source: SourcePreview | null) {
    if (!source) return;
    clearEditors();
    setSelected(null);
    setReview({ bundle: source.bundle, source, id: crypto.randomUUID() });
  }
  async function register() {
    if (!review) return;
    let saved: Artifact;
    if (review.source) saved = await library.install(review.source, context);
    else if (review.item) saved = await library.edit(review.item, review.bundle, context);
    else saved = await library.create(review.bundle, context, review.id);
    clearEditors();
    setItems(await library.list(context));
    setSelected(saved.id);
    setNotice(`Saved ${saved.bundle.manifest.name}.`);
  }
  const matches = visibleItems.filter((row) =>
    [row.bundle.manifest.name, row.origin, row.bundle.manifest.kind].some((s) =>
      s?.toLowerCase().includes(query.toLowerCase()),
    ),
  );
  return (
    <section aria-label="Artifact library" data-organization={organization ?? ""} aria-busy={busy}>
      <Card>
        <CardHeader>
          <CardTitle>Artifact library</CardTitle>
        </CardHeader>
        <CardContent>
          <Label>
            Organization{" "}
            <Select
              value={organization ?? ""}
              onChange={(e) =>
                void perform(async () => {
                  await onOrganization(e.target.value || null);
                })
              }
            >
              <option value="">All organizations</option>
              {organizations.map((o) => (
                <option value={o.id} key={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Label>
          {organization && projects.some((p) => p.org === organization) && (
            <Label>
              Project scope{" "}
              <Select
                disabled={busy}
                value={viewProject}
                onChange={(e) => {
                  clearEditors();
                  setSelected(null);
                  setItems([]);
                  setViewProject(e.target.value);
                }}
              >
                <option value="">Organization</option>
                {projects
                  .filter((p) => p.org === organization)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
            </Label>
          )}
          <Label>
            Find artifacts{" "}
            <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </Label>
          <ul>
            {matches.map((row) => (
              <li key={row.id}>
                <Button
                  variant={row.id === selected ? "secondary" : "ghost"}
                  onClick={() => {
                    clearEditors();
                    setSelected(row.id);
                  }}
                >
                  {row.bundle.manifest.name} · {row.bundle.manifest.kind} · {row.origin ?? "Studio"}{" "}
                  · v{row.bundle.manifest.version}
                </Button>
              </li>
            ))}
          </ul>
          {!matches.length && <p>No matching artifacts.</p>}
          <Button variant="outline" aria-expanded={showMcp} onClick={() => setShowMcp(!showMcp)}>
            Runner MCP servers
          </Button>
          {showMcp && <McpPanel />}
          <Label>
            New artifact{" "}
            <Select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {(["connector", "addon", "workflow", "script"] as const).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </Select>
          </Label>
          <Button disabled={busy} onClick={() => editBundle(template(kind, "Untitled"))}>
            Create definition
          </Button>
          <Label>
            Service connector{" "}
            <Select value={service} onChange={(e) => setService(e.target.value as ServiceId)}>
              {Object.entries(serviceNames).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Label>
          {(service === "mixpanel" || service === "mixpanelExport") && (
            <Label>
              Mixpanel region{" "}
              <Select value={region} onChange={(e) => setRegion(e.target.value as typeof region)}>
                <option value="us">US</option>
                <option value="eu">EU</option>
                <option value="in">India</option>
              </Select>
            </Label>
          )}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                const bundle = await library.preview(serviceBundle(service, region));
                clearEditors();
                setSelected(null);
                setReview({ bundle, id: crypto.randomUUID() });
              })
            }
          >
            Connect {serviceNames[service]}
          </Button>
          <Label>
            Import definition{" "}
            <Input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void perform(() => fromFile(file));
              }}
            />
          </Label>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void perform(async () => previewSource(await library.local()))}
          >
            Open local package
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void perform(async () => setRecommended(await recommendedList()))}
          >
            Recommended add-ons
          </Button>
          {recommended && (
            <section aria-label="Reviewed releases">
              {recommended.packages.length === 0 && <p>No reviewed releases yet.</p>}
              {recommended.packages.map((p) => (
                <Button
                  key={p.packageId}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => previewSource(await reviewedPackage(p.packageId)))
                  }
                >
                  Preview {p.name}
                </Button>
              ))}
            </section>
          )}
          <Label>
            Marketplace catalog{" "}
            <Input
              type="url"
              value={catalogUrl}
              onChange={(e) => {
                setCatalogUrl(e.target.value);
                setCatalog(undefined);
              }}
            />
          </Label>
          <Button
            variant="outline"
            disabled={busy || !catalogUrl.trim()}
            onClick={() =>
              void perform(async () => setCatalog(await marketList(catalogUrl.trim())))
            }
          >
            Open marketplace
          </Button>
          {catalog && (
            <section aria-label={catalog.name}>
              <h3>{catalog.name}</h3>
              {catalog.packages.map((p) => (
                <Button
                  key={p.packageId}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () =>
                      previewSource(await marketPackage(catalogUrl.trim(), p.packageId)),
                    )
                  }
                >
                  Preview {p.name}
                </Button>
              ))}
            </section>
          )}
          <Label>
            Git repository{" "}
            <Input
              value={sourceUrl}
              type="url"
              placeholder="HTTPS URL"
              onChange={(e) => setSourceUrl(e.target.value)}
            />
          </Label>
          <Button
            variant="outline"
            disabled={!sourceUrl.trim() || busy}
            onClick={() =>
              void perform(async () => previewSource(await library.git(sourceUrl.trim())))
            }
          >
            Preview Git package
          </Button>
        </CardContent>
      </Card>
      {draft !== null && !review && (
        <Card>
          <CardContent>
            <Label>
              Package definition{" "}
              <Textarea rows={15} value={draft} onChange={(e) => setDraft(e.target.value)} />
            </Label>
            <Button
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const bundle = await library.preview(JSON.parse(draft));
                  setReview({ bundle, item: edit, id: crypto.randomUUID() });
                })
              }
            >
              Validate and preview
            </Button>
            <Button variant="ghost" onClick={clearEditors}>
              Cancel
            </Button>
          </CardContent>
        </Card>
      )}
      {review && (
        <Card>
          <CardContent>
            <ArtifactPreview bundle={review.bundle} />
            {review.source && (
              <p>
                {review.source.origin} {review.source.commit}
              </p>
            )}
            {!organization && review.bundle.manifest.kind !== "addon" && (
              <p>Choose the organization before saving.</p>
            )}
            <Button
              disabled={busy || (!organization && review.bundle.manifest.kind !== "addon")}
              onClick={() => void perform(register)}
            >
              {review.source
                ? "Install package"
                : review.item
                  ? "Save revision"
                  : "Register artifact"}
            </Button>
            <Button variant="ghost" onClick={() => setReview(undefined)}>
              Back
            </Button>
            <Button variant="ghost" onClick={clearEditors}>
              Close
            </Button>
          </CardContent>
        </Card>
      )}
      {item && !review && draft === null && (
        <Card>
          <CardContent>
            <ArtifactPreview bundle={item.bundle} />
            {item.origin &&
              organization &&
              (item.bundle.manifest.scripts ?? [])
                .filter((entry) => item.bundle.files[entry]?.type === "journalEvent")
                .map((entry) => (
                  <EventAddon
                    key={entry + item.id}
                    item={item}
                    organization={organization}
                    entry={entry}
                    ko={ko}
                  />
                ))}
            {context && item.bundle.manifest.provider === "cloudResources" && (
              <ResourceList key={item.id} item={item} context={context} />
            )}
            {organization &&
              (item.bundle.manifest.provider === "googleCalendar" ||
                item.bundle.manifest.provider === "googleGmail") && (
                <GoogleAccount key={item.id} item={item} organization={organization} />
              )}
            {context &&
              ["workflow", "script", "addon"].includes(item.bundle.manifest.kind) &&
              (item.bundle.manifest.kind === "addon"
                ? (item.bundle.manifest.scripts ?? [])
                : [undefined]
              ).map((entry) => (
                <ScriptRunner
                  key={item.id + (entry ?? "")}
                  item={item}
                  context={context}
                  entry={entry}
                  items={items}
                  onSave={(saved) =>
                    setItems((old) => old.map((row) => (row.id === saved.id ? saved : row)))
                  }
                />
              ))}
            {organization &&
              item.owner === organization &&
              item.bundle.manifest.kind === "workflow" &&
              !!item.bundle.manifest.calls?.length && (
                <SkillDeliverySettings
                  key={item.id}
                  workflow={item}
                  organization={organization}
                  projects={projects}
                />
              )}
            {organization &&
              item.origin &&
              Object.values(item.bundle.files).some((file) => file.type === "inboxLookup") && (
                <InquirySettings
                  key={item.id + organization}
                  org={organization}
                  addon={item.id}
                  items={items}
                  ko={ko}
                />
              )}
            {organization && item.bundle.manifest.provider === "mixpanel" && (
              <MixpanelAccount key={item.id} item={item} organization={organization} />
            )}
            {organization && item.bundle.manifest.provider === "figma" && <McpPanel figma />}
            {organization && item.bundle.manifest.provider === "telegram" && (
              <TelegramAccount item={item} organization={organization} key={item.id} />
            )}
            {context && item.bundle.manifest.kind === "connector" && (
              <>
                <ServiceWebTool
                  key={item.id}
                  manifest={item.bundle.manifest}
                  organization={context.organization}
                />
                <ConnectorActions key={item.id} item={item} context={context} />
              </>
            )}
            {organization && item.bundle.manifest.baseUrl && (
              <ConnectorKeySettings
                connectorId={item.id}
                organization={organization}
                origin={item.bundle.manifest.baseUrl}
              />
            )}
            <p>
              {item.origin ?? "Studio"} · {item.folder} · <code>{item.id}</code>
            </p>
            {(item.origin?.startsWith("git:") || item.origin?.startsWith("market:")) && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const origin = item.origin;
                    if (!origin) return;
                    const next = origin.startsWith("git:")
                      ? await library.git(origin.slice(4))
                      : await marketPackage(origin.slice(7), item.bundle.manifest.packageId);
                    if (
                      next.origin !== origin ||
                      next.bundle.manifest.packageId !== item.bundle.manifest.packageId
                    )
                      throw Error("This update belongs to another package.");
                    await previewSource(next);
                  })
                }
              >
                Check package update
              </Button>
            )}
            {!item.origin && (
              <>
                <Button onClick={() => editBundle(item.bundle, item)}>Edit original</Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => setNotice(await library.export(item.id, context)))
                  }
                >
                  Export
                </Button>
              </>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  const saved = await library.copy(item.id, crypto.randomUUID(), context);
                  setItems(await library.list(context));
                  setSelected(saved.id);
                  setNotice("Saved a separate copy.");
                })
              }
            >
              Make a copy
            </Button>
            {(item.bundle.manifest.kind === "workflow" || item.bundle.manifest.kind === "script") &&
              context && (
                <Button variant="outline" onClick={() => scheduleArtifact(item, context)}>
                  Schedule this artifact
                </Button>
              )}
            {item.owner && item.owner === organization && (
              <Button
                variant="outline"
                onClick={() => {
                  setShare(true);
                  setGrants(item.grants);
                }}
              >
                Manage scope
              </Button>
            )}
            {share && context && (
              <div>
                <ul>
                  {grants.map((g, i) => (
                    <li key={`${g.organization}-${g.project ?? ""}`}>
                      {organizations.find((o) => o.id === g.organization)?.name ?? g.organization} ·{" "}
                      {g.project ?? "All projects"}{" "}
                      <Button
                        variant="ghost"
                        onClick={() => setGrants(grants.filter((_, n) => i !== n))}
                      >
                        Remove
                      </Button>
                    </li>
                  ))}
                </ul>
                <Label>
                  Share with{" "}
                  <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                    <option value="">Select organization</option>
                    {organizations
                      .filter((o) => o.id !== organization)
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                  </Select>
                </Label>
                <Label>
                  Project ID (optional){" "}
                  <Input value={project} onChange={(e) => setProject(e.target.value)} />
                </Label>
                <Button
                  disabled={!target}
                  variant="outline"
                  onClick={() => {
                    const entry = { organization: target, project: project.trim() || undefined };
                    if (
                      !grants.some(
                        (g) =>
                          g.organization === target && (g.project ?? undefined) === entry.project,
                      )
                    )
                      setGrants([...grants, entry]);
                    setTarget("");
                    setProject("");
                  }}
                >
                  Add scope
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await library.share(item, grants, context);
                      setItems(await library.list(context));
                      setShare(false);
                      setNotice("Updated scope.");
                    })
                  }
                >
                  Save scope
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {notice && <output>{notice}</output>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export default function ArtifactsPanel({
  ko = false,
  initialService,
}: { ko?: boolean; initialService?: ServiceId } = {}) {
  const { directory, error } = useDirectory();
  const parentOrganization = useContext(PanelOrganization);
  const [choice, setChoice] = useState<string | null | undefined>(undefined);
  if (!directory) return <output>{error ?? "Opening the library…"}</output>;
  const embedded = parentOrganization !== undefined;
  const requested = embedded && choice !== undefined ? choice : directory.current;
  const organization = directory.organizations.find((o) => o.id === requested)?.id ?? null;
  return (
    <PanelOrganization.Provider value={embedded ? organization : undefined}>
      <ArtifactWorkspace
        key={organization ?? ""}
        organization={organization}
        organizations={directory.organizations}
        onOrganization={async (id) => {
          if (embedded) setChoice(id);
          else await selectOrganization(id);
        }}
        initialService={initialService}
        ko={ko}
      />
    </PanelOrganization.Provider>
  );
}
