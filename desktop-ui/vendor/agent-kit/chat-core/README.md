# Chat core

Private Apache-2.0 building blocks for host-managed conversations. No provider, database, prompt or personal memory is bundled.

- `context`: continuation decisions and bounded recent/checkpoint selection. Hosts choose revisions, token budgets and formatters.
- `structured`: display-only parsing of streamed JSON. Complete array items are retained; incomplete primitives are withheld. Never execute actions from partial output.
- `evidence`: pending/working/ready/failed source state, driven by actual host events.
- `feedback`: catalog-defined reactions, corrections, bounded reflection output and protected-rule retention.

Import individual subpaths or the root. Hosts own persistence, authorization, validation of final actions and model calls. A context character budget is soft for the latest complete message; it is not a tokenizer.
