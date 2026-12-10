import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { mutate, query } from "./api";
export interface Memory {
  id: number;
  category: string;
  text: string;
}
export const listMemories = (space: string) => query<Memory[]>({ kind: "memories", space });
export function Memories({ space, ko }: { space: string; ko: boolean }) {
  const [search, filter] = useState("");
  const [items, setItems] = useState<Memory[]>([]);
  const [editor, edit] = useState<Memory | null>(null);
  const [remove, setRemove] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void listMemories(space)
      .then((rows) => {
        if (live) setItems(rows);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [space]);
  async function save() {
    setBusy(true);
    await attempt(
      async () => {
        if (remove !== null) await mutate({ kind: "deleteMemory", space, id: remove });
        else if (editor)
          await mutate({ kind: "saveMemory", space, ...editor, id: editor.id || null });
        setItems(await listMemories(space));
        edit(null);
        setRemove(null);
        setError("");
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <section aria-label={ko ? "프로젝트 기억" : "Project memory"}>
      <Label>
        {ko ? "프로젝트 기억 검색" : "Search project memory"}
        <Input value={search} maxLength={200} onChange={(e) => filter(e.currentTarget.value)} />
      </Label>
      {items
        .filter((item) => item.text.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
        .map((item) => (
          <p key={item.id}>
            <strong>{item.category}</strong> {item.text}{" "}
            <Button
              variant="ghost"
              onClick={() => {
                edit(item);
                setRemove(null);
              }}
            >
              {ko ? "수정" : "Edit"}
            </Button>{" "}
            <Button
              variant="ghost"
              onClick={() => {
                setRemove(item.id);
                edit(null);
              }}
            >
              {ko ? "삭제" : "Delete"}
            </Button>
          </p>
        ))}
      <Button
        variant="outline"
        onClick={() => {
          edit({ id: 0, category: "note", text: "" });
          setRemove(null);
        }}
      >
        {ko ? "기억 추가" : "Add memory"}
      </Button>
      {editor && (
        <Label>
          {ko ? "분류" : "Category"}
          <Select
            value={editor.category}
            onChange={(e) => edit({ ...editor, category: e.target.value })}
          >
            {["note", "run", "decision", "observation"].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Label>
      )}
      {editor && (
        <Label>
          {ko ? "기억" : "Memory"}
          <Textarea
            value={editor.text}
            onChange={(e) => edit({ ...editor, text: e.target.value })}
          />
        </Label>
      )}
      {(editor || remove !== null) && (
        <>
          <Button disabled={busy} onClick={() => void save()}>
            {remove !== null
              ? ko
                ? "삭제 확인"
                : "Confirm deletion"
              : ko
                ? "저장"
                : "Save memory"}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              edit(null);
              setRemove(null);
            }}
          >
            {ko ? "취소" : "Cancel"}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
