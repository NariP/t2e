export interface Org {
  id: string;
  name: string;
  personal: boolean;
  nickname: string;
  aliases: readonly string[];
}
function configured(): Org[] {
  try {
    const rows: unknown = JSON.parse(process.env.T2E_BRIDGE_ORGS ?? '[]');
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row): Org[] => {
      if (!row || typeof row.id !== 'string' || !row.id) return [];
      return [{
        id: row.id,
        name: typeof row.name === 'string' && row.name ? row.name : row.id,
        personal: row.personal === true,
        nickname: typeof row.nickname === 'string' ? row.nickname : '',
        aliases: Array.isArray(row.aliases) ? row.aliases.filter((a: unknown) => typeof a === 'string') : [],
      }];
    });
  } catch {
    return [];
  }
}
export const ORGS: readonly Org[] = configured();
export type OrgId = string;
export const SHARED = 'shared';
export const ALL = 'all';
export const TAGS: readonly string[] = [...ORGS.map(o => o.id), SHARED];
export const SCOPES: readonly string[] = [ALL, ...TAGS];
export const PERSONAL: OrgId = ORGS.find(o => o.personal)?.id ?? '';
export const isTag = (id: unknown): id is string => typeof id === 'string' && TAGS.includes(id);
export const org = (id: string) => ORGS.find(o => o.id === id);
export const orgName = (id: string) => org(id)?.name ?? id;
export const orgByName = (text: string) => ORGS.find(o => [o.id, o.name, ...o.aliases].some(n => n.toLowerCase() === text.toLowerCase()));
