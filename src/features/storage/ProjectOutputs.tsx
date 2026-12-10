import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
import { type Asset, Gallery, Preview, type ProjectOutput } from "./WorkspaceMedia";
import { formatBytes } from "./chat";
type Language = "en" | "ko";
type Props = { project: string; language: Language };
function ResultList({ project, language }: { project: string; language: Language }) {
  const [items, setItems] = useState<ProjectOutput[]>([]);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Asset | null>(null);
  const [pinned, setPinned] = useState<Asset | null>(null);
  const [review, setReview] = useState<{ ticket: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(24);
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  useEffect(() => {
    let live = true;
    setError("");
    invoke<ProjectOutput[]>("output_list", { project })
      .then((list) => {
        if (live) setItems(list);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [project]);
  const filtered = useMemo(
    () => items.filter((i) => i.name.toLowerCase().includes(search.toLowerCase())),
    [items, search],
  );
  const visible = useMemo(() => filtered.slice(0, limit), [filtered, limit]);
  const mediaByName = useMemo(
    () =>
      new Map(
        visible
          .filter((i) => i.kind !== "document")
          .map((item) => [
            item.name,
            { digest: item.version, name: item.name, bytes: item.bytes, source: { project, item } },
          ]),
      ),
    [visible, project],
  );
  const media = [...mediaByName.values()];
  async function refresh() {
    setItems(await invoke<ProjectOutput[]>("output_list", { project }));
  }
  async function act(action: "reveal" | "review" | "trash", item?: ProjectOutput) {
    setError("");
    setBusy(true);
    await attempt(
      async () => {
        if (action === "trash" && review) {
          await invoke("output_trash", { ticket: review.ticket });
          await refresh();
          setReview(null);
        }
        if (action === "review" && item) {
          setReview({
            ticket: await invoke<string>("output_review", { project, item }),
            name: item.name,
          });
        }
        if (action === "reveal" && item) {
          await invoke("output_reveal", { project, item });
        }
      },
      async (e) => {
        setError(String(e));
        setReview(null);
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Project materials", "프로젝트 소재")}</CardTitle>
      </CardHeader>
      <CardContent>
        <Label>
          {t("Find results", "결과물 검색")}
          <Input
            value={search}
            onChange={(e) => {
              setSearch(e.currentTarget.value);
              setLimit(24);
            }}
          />
        </Label>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setReview(null);
            void refresh().catch((e) => setError(String(e)));
          }}
        >
          {t("Refresh results", "결과물 새로고침")}
        </Button>
        {error && <p role="alert">{error}</p>}
        {visible.length === 0 && (
          <p>{t("No matching project results.", "조건에 맞는 결과물이 없어요.")}</p>
        )}
        <ul className="project-results">
          {visible.map((item) => {
            const asset = mediaByName.get(item.name);
            return (
              <li key={item.name}>
                <div>
                  {asset ? (
                    <Button variant="outline" onClick={() => setSelected(asset)}>
                      {item.kind === "image" && item.bytes <= 128 * 1024 && (
                        <span className="result-thumbnail">
                          <Preview asset={asset} thread="" zoom={100} language={language} />
                        </span>
                      )}
                      {item.name}
                    </Button>
                  ) : (
                    <span>{item.name}</span>
                  )}{" "}
                  <span>{formatBytes(item.bytes)}</span>
                </div>
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={`${t("Reveal", "Finder에서 보기")} ${item.name}`}
                  onClick={() => void act("reveal", item)}
                >
                  {t("Reveal in Finder", "Finder에서 보기")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={`${t("Trash", "휴지통으로")} ${item.name}`}
                  onClick={() => void act("review", item)}
                >
                  {t("Move to Trash", "휴지통으로")}
                </Button>
              </li>
            );
          })}
        </ul>
        {visible.length < filtered.length && (
          <Button variant="outline" onClick={() => setLimit((n) => n + 24)}>
            {t("More results", "결과 더 보기")}
          </Button>
        )}
        {review && (
          <div>
            <p>
              {language === "ko"
                ? `${review.name}을 휴지통으로 옮길까요?`
                : `Move ${review.name} to Trash?`}
            </p>
            <Button variant="destructive" disabled={busy} onClick={() => void act("trash")}>
              {t("Confirm move to Trash", "휴지통 이동 확인")}
            </Button>
            <Button variant="outline" onClick={() => setReview(null)}>
              {t("Cancel", "취소")}
            </Button>
          </div>
        )}
        {selected && (
          <Gallery
            thread=""
            items={media}
            asset={selected}
            onClose={() => setSelected(null)}
            onSelect={setSelected}
            onPin={(a) => {
              setSelected(null);
              setPinned(a);
            }}
            language={language}
          />
        )}
        {pinned && (
          <aside aria-label={t("Pinned material", "패널에 둔 소재")}>
            <strong>{pinned.name}</strong>
            <Button onClick={() => setPinned(null)}>{t("Unpin", "패널에서 닫기")}</Button>
            <Preview asset={pinned} thread="" zoom={100} language={language} />
          </aside>
        )}
      </CardContent>
    </Card>
  );
}
export function ProjectOutputs({
  project,
  language,
  expanded = false,
}: Props & { expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  return (
    <section>
      <Button
        variant="ghost"
        data-shortcut="artifacts"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {language === "ko" ? "프로젝트 결과물" : "Project results"}
      </Button>
      {open && <ResultList key={project} project={project} language={language} />}
    </section>
  );
}
