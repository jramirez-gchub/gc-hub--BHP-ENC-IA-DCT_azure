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
