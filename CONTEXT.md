# CONTEXT — domain glossary

Names for the concepts this repo's design discussions keep reaching for. Architecture reviews use these terms; if a review needs a concept that isn't here, add it.

- **Agent Skill** — one directory under `plugins/pstack/skills/` with portable `name` and `description` frontmatter.
- **Model policy** — the mapping from roles to model slugs. Defaults live in `plugins/pstack/models.json` and are stamped into each skill's Models section; the user's override sheet (`pstack-models.md`, written by `setup-pstack`) is the layer that adapts them at runtime.
- **Role** — a named unit of delegated work with its own model choice (`arena runners`, `how critics`, `swarm workers`). The role vocabulary lives in `models.json` and surfaces in `setup-pstack`'s sheet.
- **Panel** — the diverse-model panel that every role on the `panel` tier runs by default. One fact in `models.json`; the generator stamps every copy and fails on strays.
- **Generator** — `tools/generate.mjs`. Stamps facts from their single source into every committed copy and validates cross-file contracts. CI runs it with `--check` and fails on any stale copy.
- **Generator-owned copy** — a committed value written by the generator, such as a manifest version or Models section. Regeneration overwrites hand edits, and CI catches any difference.
- **VERSION** — the repo-root file holding the canonical plugin version. Only a release changes it: `bun tools/release.mjs fold` raises it, folds the `changes/` fragments into the matching `CHANGES.md` heading, and regenerates; plugin auto-update installs by this number.
- **Sync boundary** — the split between what upstream pstack owns (skill content) and what this port owns (Cursor-to-Claude-Code translation, plus the named forks declared in `tools/forks.json`). Defined in [CONTRIBUTING.md](CONTRIBUTING.md); enforced by `tools/sync.mjs`, whose substitution table and denylist live in `tools/substitutions.json` and which fails on any fork `tools/forks.json` does not declare.
- **Upstream pin** — the per-component upstream SHA in `tools/upstream.json` that the port is synced to. `sync.mjs` advances it only when a sync completes without denylist hits or three-way binary conflicts. A text conflict does not hold it back: the conflict is written into the tree with git's markers, which the generator rejects.
- **Invariants** — layout and flag rules enforced inside `tools/generate.mjs` (`agentSkills`, `validatePluginLayout`); `tests/invariants.test.mjs` proves each can fail against fixture trees. `tests/skill-collision-repro.sh` is the one behavioral check, needing the `claude` CLI.
