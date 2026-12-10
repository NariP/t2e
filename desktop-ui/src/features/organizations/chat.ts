import { addGitProfile, bindGitProfile, routeGitProfile } from "./git-policy.ts";
import { type Directory, addOrganization, changeOrganization, setCurrent } from "./policy.ts";

function named(s: Directory, name: string) {
  const org = s.organizations.find((row) => row.name.toLowerCase() === name.trim().toLowerCase());
  if (!org) throw new Error("Organization not found.");
  return org;
}

const newOrg = /^create organization\s+(.+)$/i;
const koreanNew = /^(.+?)\s+조직\s*(?:만들어줘|생성해줘|추가해줘)$/u;

export function organizationCommand(
  s: Directory,
  input: string,
  newId = crypto.randomUUID() as string,
) {
  const cmd = input.trim();
  if (/^(organizations|list organizations|show organizations|조직\s*목록)$/i.test(cmd))
    return { state: s, text: s.organizations.map((row) => row.name).join(", ") };
  const name = (newOrg.exec(cmd) ?? koreanNew.exec(cmd))?.[1];
  if (name) {
    const state = addOrganization(s, newId, name);
    return { state, text: name.trim() };
  }
  const select =
    /^(?:switch to|select organization)\s+(.+)$/i.exec(cmd) ??
    /^(.+?)\s*조직으로\s*(?:변경|전환)(?:해줘)?$/u.exec(cmd);
  if (select?.[1]) {
    const next = select[1].trim();
    const id = /^(all|전체)$/i.test(next) ? null : named(s, next).id;
    return { state: setCurrent(s, id), text: next };
  }
  const color =
    /^set organization (.+?) color (#[\da-f]{6})$/i.exec(cmd) ??
    /^(.+?)\s*조직\s*색(?:상)?을?\s*(#[\da-f]{6})(?:으로\s*바꿔줘)?$/iu.exec(cmd);
  if (color?.[1] && color[2]) {
    const row = named(s, color[1]);
    return { state: changeOrganization(s, row.id, row.name, color[2]), text: row.name };
  }
  const rename =
    /^rename organization (.+?) to (.+)$/i.exec(cmd) ??
    /^(.+?)\s*조직\s*이름을\s*(.+?)(?:으)?로\s*바꿔줘$/u.exec(cmd);
  if (rename?.[1] && rename[2]) {
    const row = named(s, rename[1]);
    return { state: changeOrganization(s, row.id, rename[2], row.color), text: rename[2].trim() };
  }
  const addGit =
    /^add git author (.+?) <([^<>]+)>$/i.exec(cmd) ??
    /^(?:Git|깃) 작성자 (.+?) <([^<>]+)> 추가(?:해줘)?$/iu.exec(cmd);
  const setGit =
    /^set default git author (.+)$/i.exec(cmd) ??
    /^기본 (?:Git|깃) (?:작성자|프로필)(?:를|을)? (.+?)(?:으)?로 (?:설정|지정)(?:해줘)?$/iu.exec(
      cmd,
    );
  const showGit =
    /^(show default git (?:author|profile)|기본 (?:Git|깃) (?:작성자|프로필)(?:를|을)? (?:보여줘|확인))$/iu.test(
      cmd,
    );
  if (!addGit && !setGit && !showGit) return null;
  const org = s.current;
  if (!org) throw new Error("Choose an organization for Git profiles.");
  if (addGit?.[1] && addGit[2])
    return {
      state: addGitProfile(s, { id: newId, org, name: addGit[1], email: addGit[2] }),
      text: `${addGit[1]} <${addGit[2]}>`,
    };
  if (setGit?.[1]) {
    const name = setGit[1].toLowerCase();
    const matches =
      s.git?.profiles.filter(
        (p) =>
          p.org === org &&
          [p.name, p.email, `${p.name} <${p.email}>`].some((label) => label.toLowerCase() === name),
      ) ?? [];
    const [match] = matches;
    if (!match) throw new Error("Git profile not found.");
    if (matches.length > 1) throw new Error("Choose a Git profile by its email.");
    return {
      state: bindGitProfile(s, org, null, match.id),
      text: `${match.name} <${match.email}>`,
    };
  }
  const current = routeGitProfile(s, org, null);
  return {
    state: s,
    text: current ? `${current.name} <${current.email}>` : "No default Git profile.",
  };
}
