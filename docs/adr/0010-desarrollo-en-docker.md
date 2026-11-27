# 0010. Entorno de desarrollo completo en Docker con hot reload

> Nota (ADR 0025, 2026-11-24): `make dev` levanta también SQL Server (`mssql`) y 3 servicios de inicio (`mssql-tls`, `db-init`, `db-migrate`). Son 13 servicios con los del mundo simulado.

> Nota (ADR 0013): PostgreSQL y el servicio de IA ya no existen. `make dev` levanta `web`, `idp` y `valkey`.

> Nota (ADR 0020): `make dev` también levanta el mundo simulado (`apps/simulator`), que es la única fuente de datos de la aplicación. Usa 3 archivos de Compose: `compose.yaml`, `compose.sim.yaml` y `compose.dev.yaml`. `pnpm dev` en el equipo no tiene datos sin el simulador.

- Estado: Aceptada
- Fecha: 2026-11-11

## Contexto

Antes, Nuxt corría en el equipo con `pnpm dev` y el resto del stack corría en Docker. Para levantar el sistema había que ejecutar 6 comandos y tener Node 24 en el equipo.

Si Nuxt corre en un contenedor, el issuer OIDC tiene un problema. El navegador llega al IdP por `localhost:8090`, pero dentro de un contenedor `localhost` es el propio contenedor. El IdP de desarrollo escribe en `iss` el host de la petición, y el servicio de IA valida `iss`. Por eso el navegador, Nuxt y el servicio de IA deben usar la misma URL del IdP.

## Decisión

- `make dev` levanta todo el stack en Docker con `docker compose up --build --watch`. Usa `infra/compose.yaml` más `infra/compose.dev.yaml`. Es el mismo patrón de otros proyectos del equipo.
- El IdP de desarrollo usa el issuer `http://idp.localhost:8090/gchub`:
  - Los navegadores y curl resuelven `*.localhost` a `127.0.0.1` (RFC 6761).
  - En la red de Docker, `idp.localhost` es un alias del servicio `idp`.
  - El IdP escucha en el puerto 8090 dentro y fuera del contenedor.
- Nuxt acepta HTTP sin TLS hacia el IdP solo si se cumplen 2 condiciones (`shared/auth/local-dev-host.ts`):
  1. `NUXT_OIDC_ALLOW_INSECURE_LOCAL_IDP=true`. El valor por defecto es `false`. Solo `compose.dev.yaml` y el `.env` de desarrollo lo activan.
  2. El host del issuer es `localhost`, `127.0.0.1` o termina en `.localhost`.
- El nombre del host no es suficiente. En un clúster, los search domains de DNS pueden resolver `idp.localhost` a un servicio de otro namespace. Por eso el flag es obligatorio.
- Las imágenes de desarrollo son las etapas `dev` de cada Dockerfile. CI y producción usan `--target runtime`. En los 2 Dockerfiles, la etapa `dev` está antes de `runtime`. Así, un build sin `--target` produce la imagen `runtime`.
- `docker compose watch` copia el código al contenedor:
  - Nuxt recarga con HMR de Vite.
  - `ia-api` recarga con `uvicorn --reload`.
  - `ia-worker` se reinicia.
  - Un cambio en `package.json`, `pnpm-lock.yaml`, `pyproject.toml` o `uv.lock` reconstruye la imagen.
- `watch` reemplaza el archivo en el contenedor. El watcher nativo de Vite pierde el archivo después del primer cambio. Por eso `NUXT_DEV_POLLING=true` activa el modo polling (300 ms) solo en `make dev`.
- Los contenedores de desarrollo mantienen `cap_drop: [ALL]` y `no-new-privileges`. `ia-api` e `ia-worker` tienen el sistema de archivos con escritura, porque `watch` copia archivos en ellos. Los demás servicios siguen en solo lectura.
- Cada contenedor recibe solo las variables que usa. El contenedor `web` no recibe las contraseñas de PostgreSQL de otros roles.
- `pnpm dev` en el equipo sigue disponible como alternativa.

## Consecuencias

- El equipo solo necesita Docker (Compose 2.23 o superior) y GNU Make. Node solo hace falta para lint, typecheck, tests y el editor.
- Un `.env` creado antes de este ADR no sirve para `pnpm dev` en el equipo. `make dev` no usa esos valores. Para usar `pnpm dev`, cambia 2 valores en `.env`:
  - `NUXT_OIDC_ISSUER=http://idp.localhost:8090/gchub`
  - Agrega `NUXT_OIDC_ALLOW_INSECURE_LOCAL_IDP=true`
- Desde un contenedor, todas las peticiones llegan a Nuxt con la IP del gateway de Docker. El rate limit de desarrollo es compartido entre el navegador y el smoke test.
- Safari no siempre resuelve `*.localhost`. Usa Chrome, Edge o Firefox en desarrollo.
- Sin BuildKit, el builder clásico construye todas las etapas anteriores al target. Con la etapa `dev` antes de `runtime`, `make dev` no construye las imágenes de producción.
