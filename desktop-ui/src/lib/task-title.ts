export function taskTitle(title: string) {
  const body = title.replace(/^.*? · /, "");
  const manner = [
    "묻지 말고",
    "끝까지",
    "코드 수정 금지",
    "수정 금지",
    "읽기 전용",
    "푸시 금지",
    "배포 금지",
    "tier:",
  ];
  const clean = (s: string) => {
    let out = s.split(" — ")[0] ?? s;
    for (const m of manner) out = out.split(m).join("");
    return out.replace(/^[\s,.:·\-—]+|[\s,.:·\-—]+$/g, "").replace(/\s+/g, " ");
  };
  const inside = [...body.matchAll(/\[([^\]]*)\]?/g)].map((m) => m[1] ?? "");
  const outside = clean(body.replace(/\[[^\]]*\]?/g, ""));
  const picked =
    outside.length >= 4
      ? outside
      : inside.map(clean).find((s) => s.length >= 4) || outside || "작업";
  return picked.length > 30 ? `${picked.slice(0, 30)}…` : picked;
}
