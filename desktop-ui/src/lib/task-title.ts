import lists from "./recognition.json" with { type: "json" };
const manner = [...lists.title_modifiers.ko, ...lists.title_modifiers.en];

export function taskTitle(title: string) {
  const body = title.replace(/^.*? · /, "");
  const clean = (s: string) => {
    let out = s.split(" — ")[0] ?? s;
    for (const m of manner) out = out.split(m).join("");
    return out.replace(/^[\s,.:·\-—]+|[\s,.:·\-—]+$/g, "").replace(/\s+/g, " ");
  };
  const inside = [...body.matchAll(/\[([^\]]*)\]?/g)].map((m) => m[1] ?? "");
  const outside = clean(body.replace(/\[[^\]]*\]?/g, ""));
  const picked =
    outside.length >= 4 ? outside : inside.map(clean).find((s) => s.length >= 4) || outside;
  return picked;
}
