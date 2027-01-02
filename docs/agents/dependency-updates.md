# Actualizar dependencias y ejecutar `bun install`

bun instala y lanza los scripts; Node ejecuta la web, el worker y las herramientas.
Nunca `bun test`: es el runner propio de bun. Los tests son `bun run test`.

## Reglas

- Usa la caché por defecto de bun (`~/.bun/install/cache`). No redirijas
  `BUN_INSTALL_CACHE_DIR`, `XDG_DATA_HOME` ni `XDG_CACHE_HOME`, ni uses una caché vacía.
- Limita la concurrencia en una máquina cargada y no lances instalaciones en paralelo.
- Si `bun install` falla o se cancela, mira el error y comprueba que no quedan
  procesos (`pgrep -fl 'bun install'`) antes de repetirlo.
- Si el sandbox bloquea la escritura en la caché, pide **un `danger-full-access`
  puntual para ese comando**, con justificación. No cambies el modo global de la sesión.

El 2026-11-14, un `XDG_DATA_HOME` redirigido dejó al gestor anterior (pnpm) en un bucle de
autoinstalación que saturó la máquina. De ahí la primera regla.

## Protecciones de la instalación

- `trustedDependencies` (`package.json`) lista los únicos paquetes que pueden ejecutar scripts de
  instalación: `esbuild`. Sustituye a la lista que bun permite por defecto, así que `sharp`
  y `unrs-resolver` siguen sin ejecutarlos.
- `minimumReleaseAge` (`bunfig.toml`) descarta versiones publicadas hace menos de un día.
  Para una corrección urgente, añade el paquete a `minimumReleaseAgeExcludes` y quítalo después.
- `linker = "isolated"` (`bunfig.toml`): un paquete solo puede importar lo que declara.

## Procedimiento

1. Mira la carga con `uptime`. Si es alta, espera.
2. Comprueba que `bun --version` coincide con `packageManager`. Al subir bun, cambia a la vez
   `packageManager` y la imagen `oven/bun` del `Dockerfile`. Al subir PostgreSQL, cambia a la vez
   la imagen de `compose.yaml` y la de `.github/postgres.sh`, que es la de las pruebas en CI.
3. Si el árbol tiene cambios sin commitear, trabaja en un worktree separado de `origin/main`:

   ```sh
   git worktree add .worktrees/deps -b chore/dependency-updates origin/main
   ```

4. Edita `package.json` con las versiones objetivo. No bajes `next` ni `eslint-config-next`
   por debajo de lo que ya hay en `main`: las PRs de Dependabot pueden estar calculadas sobre
   un `main` viejo.
5. Instala y revisa en el diff de `bun.lock` que solo cambia lo que esperabas:

   ```sh
   nice -n 19 bun install --prefer-offline --concurrent-scripts=1 --network-concurrency=4
   ```

6. Verifica antes de publicar:

   ```sh
   bun install --frozen-lockfile
   bun run typecheck
   bun run lint
   bun run test
   bun run test:agent
   bun run build
   ```

   Las migraciones y los e2e necesitan Postgres (`compose.yaml`). Si no se levanta, dilo
   expresamente: no des por verificado lo que no se ejecutó.

7. Commit y push solo si está verde, sin archivos ajenos ni cambios no relacionados.
8. Borra el worktree y la rama temporales al terminar.

## Solo el lockfile

`bun install --lockfile-only` actualiza `bun.lock` sin instalar. Entonces no se puede afirmar
que la actualización es segura: CI tendrá la última palabra.
