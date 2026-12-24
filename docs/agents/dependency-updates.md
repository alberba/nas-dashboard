# Actualizar dependencias y ejecutar `pnpm install`

## Qué pasó (2026-11-14)

Se intentaron aplicar a mano las PRs de Dependabot en un worktree nuevo,
`.worktrees/deps`. Para que el sandbox no escribiera en `$HOME`, se
redirigieron `XDG_DATA_HOME`, `XDG_CACHE_HOME` y el store de pnpm dentro del
repositorio:

```sh
XDG_DATA_HOME="$PWD/.data" pnpm install --store-dir "$PWD/.pnpm-store"
```

Eso rompió el arranque de pnpm: no encontró su versión gestionada (`12.15.0`)
en el `XDG_DATA_HOME` nuevo y entró en un bucle de autoinstalación. Dejó
**2.118** directorios `12.15.0_tmp_*` con un `package.json` vacío y nunca creó
el enlace `12.15.0`. El bucle saturó I/O y CPU (load ~70) durante varios
minutos; la instalación real no llegó a empezar.

Señal de alarma: si aparecen muchos `12.15.0_tmp_*`, la carga sube o `pnpm`
no termina en ~1 minuto, cancelar el comando y comprobar
`pgrep -af pnpm`. No volver a lanzarlo.

Un `XDG_DATA_HOME` normal tiene un enlace válido:

```
~/.local/share/pnpm/.tools/pnpm/12.15.0 -> 12.15.0_tmp_540928
```

## Reglas

- **No** redirigir `XDG_DATA_HOME` ni `XDG_CACHE_HOME` para pnpm.
- **No** usar `--store-dir` dentro del repo ni un store vacío. pnpm guarda ahí
  su propia versión y su store; un directorio vacío dispara el bucle.
- **No** ejecutar `pnpm install` dos veces seguidas si el primero falla o se
  cancela. Antes, mirar el error y comprobar que no quedan procesos.
- Si el sandbox bloquea la escritura en `~/.local/share/pnpm` (política
  `workspace-write`), pedir **un `danger-full-access` puntual para ese
  comando**, con justificación. Es preferible a inventar rutas alternativas.
  No cambiar el modo global de la sesión.

## Procedimiento seguro

1. **Mirar la carga antes de empezar**:

   ```sh
   uptime
   pgrep -af 'pnpm|node'
   ```

   Si ya hay carga alta, esperar. No lanzar instalaciones en paralelo.

2. **Comprobar pnpm sin bootstrap**:

   ```sh
   pnpm -v   # debe imprimir 12.15.0, la versión de packageManager
   ```

   Si arranca una instalación de sí mismo, dejarla terminar y comprobar que
   aparece el enlace `~/.local/share/pnpm/.tools/pnpm/12.15.0`. Si no aparece
   en ~1 minuto, cancelar y revisar antes de seguir.

3. **Trabajar en un worktree separado** de `origin/main` cuando el árbol
   principal tenga cambios sin commitear:

   ```sh
   git worktree add .worktrees/deps -b chore/dependency-updates origin/main
   ```

4. **Editar `package.json`** con las versiones objetivo. No bajar `next` ni
   `eslint-config-next` por debajo de lo que ya hay en `main`; las PRs de
   Dependabot pueden estar calculadas sobre un `main` viejo.

5. **Instalar reutilizando el store por defecto, con concurrencia limitada**:

   ```sh
   nice -n 19 ionice -c 3 pnpm install \
     --prefer-offline --child-concurrency=1 --network-concurrency=4
   ```

   - Ejecutar con timeout y comprobar `uptime` durante la operación.
   - Si el sandbox deniega la escritura en el store, repetir **solo ese
     comando** con `danger-full-access` aprobado.
   - Solo se descargan las versiones nuevas; no recrear un store desde cero.

6. **Verificar antes de publicar**:

   ```sh
   pnpm typecheck
   pnpm lint
   pnpm test
   pnpm test:agent
   pnpm build
   ```

   Las migraciones y los e2e necesitan Postgres (`compose.yaml`). Si no se
   levanta, decirlo expresamente: no dar por verificado lo que no se ejecutó.

7. **Commit y push solo si está verde**. No incluir archivos sucios ajenos ni
   cambios no relacionados.

8. **Limpiar** el worktree y las cachés temporales al terminar:

   ```sh
   git worktree remove --force .worktrees/deps
   git branch -D chore/dependency-updates
   ```

## Atajo aceptable

Si solo se quiere actualizar el lockfile y dejar la validación a CI:

```sh
pnpm install --lockfile-only --prefer-offline
```

Pero entonces no se puede afirmar que la actualización es segura: CI tendrá
la última palabra.
