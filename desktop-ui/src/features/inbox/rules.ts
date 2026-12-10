export type Rule = {
  field: "subject" | "sender" | "place" | "body";
  term: string;
  label: "hide" | "normal" | "important" | "reply";
};
export function parseInboxRule(text: string): Rule | { missing: "place" } | null {
  const line = text.trim().replace(/[.!。]+$/u, "");
  let match = line.match(
    /^(.{1,150}?)\s*(?:메일|알림)(?:은|는)?\s*(?:항상\s*)?(중요|일반|숨김)(?:로|으로)?(?:\s*(?:표시|분류|해줘|해 줘))*$/u,
  );
  if (match)
    return {
      field: "subject",
      term: (match[1] ?? "").trim(),
      label: match[2] === "중요" ? "important" : match[2] === "일반" ? "normal" : "hide",
    };
  match = line.match(
    /^#?(.{1,100}?)\s*채널(?:\s*논의|\s*알림)?(?:은|는)?\s*(?:안 봐도 돼|숨겨줘|숨김)$/u,
  );
  if (match)
    return (match[1] ?? "").trim() === "이"
      ? { missing: "place" }
      : { field: "place", term: (match[1] ?? "").trim(), label: "hide" };
  match = line.match(/^hide notifications from channel #?(.{1,100})$/iu);
  if (match) return { field: "place", term: (match[1] ?? "").trim(), label: "hide" };
  match = line.match(/^mark (?:mail|notifications) about (.{1,150}) as (important|normal)$/iu);
  if (match)
    return {
      field: "subject",
      term: (match[1] ?? "").trim(),
      label: (match[2] ?? "").toLowerCase() === "important" ? "important" : "normal",
    };
  return null;
}
