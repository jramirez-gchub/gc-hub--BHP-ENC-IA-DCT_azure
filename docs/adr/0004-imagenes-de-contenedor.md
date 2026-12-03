# 0004. Imágenes de contenedor fijadas por digest; DHI en producción

> Nota (ADR 0025, 2026-11-24): las imágenes de desarrollo incluyen ahora `mcr.microsoft.com/mssql/server:2025-CU11-ubuntu-24.04`, fijada por tag y digest.

- Estado: Aceptada
- Fecha: 2026-11-11

## Decisión

- Todas las imágenes base se fijan por tag y digest SHA-256. Renovate las actualiza.
- En desarrollo y CI se usan las imágenes oficiales (`python:3.14-slim`, `node:24-alpine`, `postgres:18.6-alpine`, `valkey/valkey:9.1.3-alpine`).
- En producción la base se cambia por Docker Hardened Images (gratis, Apache 2.0, con SBOM y procedencia).
- Los contenedores corren sin root, con sistema de archivos de solo lectura, sin capabilities y con `no-new-privileges`.
- CI firma las imágenes con cosign (keyless) y publica la atestación SLSA de build.

## Consecuencias

- El equipo de plataforma debe tener acceso al registro de DHI antes del primer despliegue.
- El Docker local no tiene BuildKit; los Dockerfiles no usan `RUN --mount`.

## Actualización (12-nov-2026): primera ejecución del CI

La primera ejecución del CI en `main` falló en el escaneo de la imagen `runtime`: 1 aviso crítico (`zlib` de Alpine) y 6 altos (`undici` y `brace-expansion`, dentro del `npm` de la imagen base). La aplicación no tenía avisos.

- La etapa `runtime` de `apps/web/Dockerfile` ya no tiene `npm`, `npx`, `corepack` ni `yarn`. El contenedor ejecuta solo `node`.
- La etapa `runtime` instala la versión corregida de `zlib` del repositorio de Alpine. Es una medida temporal: el paquete no queda fijado por digest. Quita esa línea cuando un digest nuevo de `node:24-alpine` traiga `zlib` 1.4 o superior.
- Con estos 2 cambios, el escaneo (Grype, corte en severidad alta, solo avisos con corrección) da 0 avisos.
- El job `publish` de `containers.yml` queda apagado por defecto: todavía no hay un entorno de despliegue. Se enciende con la variable de repositorio `PUBLISH_IMAGES=true`.
- El nombre de la imagen publicada usa el nombre del repositorio en minúsculas. Un registro no acepta mayúsculas.
- Pendiente sin cambio: en producción la base pasa a Docker Hardened Images. Ese cambio quita también estos paquetes.

## Actualización (26-nov-2026): Node 24.22.3 y OpenSSL de Alpine

El escaneo de la imagen `runtime` falló otra vez, sin cambios en la aplicación: 15 avisos altos de la imagen base. 7 son de Node 24.22.2 y 8 son de `libcrypto3` y `libssl3` 3.5.9-r0 (4 CVE en cada paquete).

- El digest de `node:24-alpine` pasa a `sha256:116b800c…6e85f5` (Node 24.22.3, publicado el 2026-11-10). Cambia en `apps/web/Dockerfile`, `apps/simulator/Dockerfile` y `Makefile`.
- La etapa `runtime` instala también `libcrypto3` y `libssl3` 3.5.9-r1 del repositorio de Alpine. Es la misma medida temporal que `zlib`: quita cada paquete de la línea `apk add` cuando el digest de la imagen base lo traiga corregido.
- `zlib` sigue en la línea: el digest nuevo trae `zlib` 1.3.2-r1.
- Toda etapa nueva que el CI escanea debe repetir esa línea `apk add`.

## Actualización (3-dic-2026): BusyBox de Alpine

El escaneo de las imágenes `runtime` y `migrate` falló otra vez, sin cambios en la aplicación: 1 aviso alto (CVE-2026-140044) en `busybox`, `busybox-binsh` y `ssl_client` 1.37.0-r31 de la imagen base.

- Las etapas `runtime` y `migrate` instalan también `busybox`, `busybox-binsh` y `ssl_client` 1.37.0-r32 del repositorio de Alpine. Es la misma medida temporal que `zlib` y OpenSSL.
- Quita los 3 paquetes de la línea `apk add` cuando el digest de `node:24-alpine` traiga 1.37.0-r32 o superior. El digest publicado el 2026-12-01 (`sha256:da569d43…061a4c`, Node 24.23.0) todavía trae 1.37.0-r31.
- Con este cambio, Grype da 0 avisos en las 2 imágenes.
