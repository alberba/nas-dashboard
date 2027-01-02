<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Coding standard

Read `CODING_STANDARD.md` before writing or editing any test, and before changing user-facing text.

## Gestor de paquetes

Usa `bun` (`bun install --frozen-lockfile`, `bun run <script>`, `bunx`); Node sigue siendo el runtime.
Nunca `bun test`: es el runner propio de bun, no el script `test`.

Antes de tocar dependencias o de ejecutar `bun install`, lee
`docs/agents/dependency-updates.md`. No redirijas `XDG_DATA_HOME`,
`XDG_CACHE_HOME` ni `BUN_INSTALL_CACHE_DIR`, ni uses una caché vacía: usa la caché
por defecto de bun y limita la concurrencia. Si el sandbox la bloquea, pide un
`danger-full-access` puntual solo para ese comando.

## Interfaz

Para ver la web con datos, sacar capturas o hacer prototipos, lee `docs/agents/ui.md`.

## Agent skills

### Issue tracker

Issues en GitHub Issues del repo `alberba/nas-dashboard` (CLI `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Etiquetas por defecto: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` en la raíz. See `docs/agents/domain.md`.
