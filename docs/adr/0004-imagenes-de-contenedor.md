# 0004. Imágenes de contenedor fijadas por digest; DHI en producción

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
