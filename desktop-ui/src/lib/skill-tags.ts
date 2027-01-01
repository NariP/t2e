import type { EngineCommand } from "./engine-commands.ts";

export type SkillTag = { name: string; insert: string };
export type TagRange = { start: number; end: number; kind: "bot" | "skill" };
const LIMIT = 8;

const EMPTY_TAGS: readonly TagRange[] = Object.freeze([]);
const byList = new WeakMap<readonly EngineCommand[], Map<string, EngineCommand>>();
function skillsByInsert(commands: readonly EngineCommand[]) {
  const cached = byList.get(commands);
  if (cached) return cached;
  const found = new Map<string, EngineCommand>();
  for (const command of commands)
    if (command.enabled && command.kind === "skill") found.set(command.insert.trim(), command);
  byList.set(commands, found);
  return found;
}

export function taggedSkills(text: string, commands: readonly EngineCommand[]): SkillTag[] {
  const known = skillsByInsert(commands);
  const tags = new Map<string, SkillTag>();
  for (const word of text.trim().split(/\s+/u).slice(1)) {
    const skill = known.get(word);
    if (skill && tags.size < LIMIT) tags.set(word, { name: skill.name, insert: word });
  }
  return [...tags.values()];
}

export function tagRanges(
  text: string,
  commands: readonly EngineCommand[],
  bots?: readonly string[],
): readonly TagRange[] {
  if (!text || !/[@/$]/u.test(text)) return EMPTY_TAGS;
  const known = skillsByInsert(commands);
  const ranges: TagRange[] = [];
  for (const match of text.matchAll(/(?<=^|\s)(?:@\{[^{}\n]+\}|@[^\s@{}]+|[/$]\S+)/gu)) {
    const word = match[0];
    const bot = word.startsWith("@") && (!bots || bots.includes(word));
    if (bot || known.has(word))
      ranges.push({
        start: match.index,
        end: match.index + word.length,
        kind: bot ? "bot" : "skill",
      });
  }
  return ranges.length ? ranges : EMPTY_TAGS;
}

export function tagSegments(text: string, ranges: readonly TagRange[]) {
  const parts: { text: string; kind?: TagRange["kind"]; start?: number }[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.start > at) parts.push({ text: text.slice(at, range.start) });
    parts.push({ text: text.slice(range.start, range.end), kind: range.kind, start: range.start });
    at = range.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
