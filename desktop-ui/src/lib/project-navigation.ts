export function projectGroups(projects: import("./workspace").Project[]) {
  const connected = projects.filter((p) => !p.assistant);
  const path = (s: string | null) => s?.replace(/\/+$/, "") ?? "";
  const groupId = (id: string) => {
    const own = connected.find((p) => p.id === id);
    if (!own || !own.path) return id;
    return (
      connected
        .filter(
          (p) =>
            p.org === own.org &&
            p.path &&
            (p.id === id || path(own.path).startsWith(`${path(p.path)}/`)),
        )
        .sort((a, b) => path(a.path).length - path(b.path).length)[0]?.id || id
    );
  };
  return { groupId, roots: connected.filter((p) => groupId(p.id) === p.id) };
}
