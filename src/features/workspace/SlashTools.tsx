import { Button } from "../../components/ui/button";
import { filterSlash } from "./slash";

export function CommandList({
  text,
  ko,
  select,
}: { text: string; ko: boolean; select: (s: string) => void }) {
  const visible = filterSlash(text);
  if (!visible.length) return null;
  return (
    <section aria-label={ko ? "슬래시 명령" : "Slash commands"}>
      {visible.map((c) => (
        <Button
          key={c.name}
          variant="ghost"
          onClick={() => select(c.name)}
        >{`/${c.name} · ${ko ? c.ko : c.en}`}</Button>
      ))}
    </section>
  );
}
