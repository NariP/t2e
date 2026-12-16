import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

export function extractReleaseNotes(markdown, version) {
  const target = version.replace(/^v/u, "");
  let start;
  let end;
  for (const heading of markdown.matchAll(/^## \[([^\]\r\n]+)\][^\r\n]*/gmu)) {
    if (start !== undefined) {
      end = heading.index;
      break;
    }
    if (heading[1] === target) start = heading.index + heading[0].length;
  }
  if (start === undefined) throw new Error(`Missing release notes for version ${target}.`);
  const notes = markdown.slice(start, end).trim();
  if (!notes) throw new Error(`Empty release notes for version ${target}.`);
  return notes;
}

export async function readReleaseNotes(version, filePath = "CHANGELOG.md") {
  return extractReleaseNotes(await readFile(filePath, "utf8"), version);
}

if (import.meta.main) {
  try {
    const string = { type: "string" };
    const { values } = parseArgs({ options: { version: string, file: string, output: string } });
    if (!values.version?.trim()) throw new Error("Provide --version <semver>.");
    const notes = await readReleaseNotes(values.version, values.file);
    if (values.output !== undefined) await writeFile(values.output, notes);
    else console.log(notes);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
