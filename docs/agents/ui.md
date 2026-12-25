# Ver y rediseñar la interfaz

## Ver la web con datos

Con un PostgreSQL local en `DATABASE_URL`:

```sh
pnpm build && pnpm demo   # imprime la dirección y la cuenta; Ctrl+C borra su base
pnpm shots                # en otra terminal: todas las vistas a 1440, 1000 y 390 px
pnpm shots --views summary --only '[data-block="availability"]'
```

`pnpm demo` inventa un mes de historial y no arranca ningún agente: lo que se lee en directo del NAS (Mantenimiento, logs) sale sin datos. Para ver un estado concreto, cambia `scripts/demo/seed.ts`; las respuestas de Jellyfin están en `scripts/demo/jellyfin.ts`.

Una captura de página entera ocupa mucho contexto. Mira una completa al principio y otra al final; entre medias, recorta con `--only` al bloque que cambia.

## Prototipos

- Un archivo HTML por bloque, escrito entero y editado en el sitio. Una página corta los reúne cuando haya que ver el conjunto.
- Fuera del repositorio hasta que el usuario elija uno.
- La versión elegida se prueba con ratón, teclado y táctil antes de programarla.
