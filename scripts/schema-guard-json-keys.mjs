const STALE_READS = new Map([
  ["routines/model.rs", [/"\$\.project"/u, /'\$\.project'/u]],
  ["today/open_threads.rs", [/'\$\.(?:project|thread)'/u]],
  ["workspace/tools/routines.rs", [/\["spec"\]\["(?:project|thread)"\]/u]],
  ["remote/rpc/mobile.rs", [/\bspec\["(?:project|thread)"\]/u]],
  ["remote/rpc/transcript.rs", [/\bs\["(?:project|thread)"\]/u]],
]);

const OWNED_FIELDS = [
  { file: "tickets.rs", type: "GenerationKey", required: ["org"], stale: ["organization"] },
  { file: "flows.rs", type: "Seed", required: ["project_id"], stale: ["project"] },
  {
    file: "routines/model.rs",
    type: "Definition",
    required: ["space_id", "thread_id"],
    stale: ["project", "thread"],
  },
  {
    file: "routines/artifact.rs",
    type: "Reference",
    required: ["org", "project_id"],
    stale: ["organization", "project"],
  },
  {
    file: "workspace/tools/workflows/state.rs",
    type: "Run",
    required: ["org", "thread_id", "state"],
    stale: ["thread", "status"],
  },
  {
    file: "storage/creative/queue.rs",
    type: "Request",
    required: ["org", "thread_id"],
    stale: ["organization", "thread"],
  },
  { file: "today/memory_sections.rs", type: "Lesson", required: ["origin"], stale: ["source"] },
  { file: "artifacts/google.rs", type: "Receipt", required: ["org"], stale: ["organization"] },
  {
    file: "artifacts/store.rs",
    type: "Context",
    required: ["org", "project_id"],
    stale: ["organization", "project"],
  },
  {
    file: "organizations/connector.rs",
    type: "Binding",
    required: ["org"],
    stale: ["organization"],
  },
];

export function inspectJsonKeyNames(files) {
  const source = new Map(files.map(({ name, text }) => [name, text]));
  const errors = [];
  for (const [name, patterns] of STALE_READS) {
    const text = source.get(name);
    if (!text) {
      errors.push(`${name}: missing owner of renamed keys`);
      continue;
    }
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) errors.push(`${name}: legacy JSON read ${match[0]}`);
    }
  }
  for (const row of OWNED_FIELDS) {
    const body = source
      .get(row.file)
      ?.match(new RegExp(`\\bstruct ${row.type} \\{\\n([\\s\\S]+?)^\\}`, "mu"))?.[1];
    if (!body) {
      errors.push(`${row.file}: missing definition of ${row.type}`);
      continue;
    }
    const fields = new Set(
      [...body.matchAll(/^\s+(?:pub(?:\([^)]*\))?\s+)?(\w+):/gmu)].map((m) => m[1]),
    );
    for (const name of row.required)
      if (!fields.has(name)) errors.push(`${row.file}: ${row.type} requires ${name}`);
    for (const name of row.stale)
      if (fields.has(name)) errors.push(`${row.file}: ${row.type} reintroduces ${name}`);
  }
  return errors;
}
