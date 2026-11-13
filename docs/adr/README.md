# Registro de decisiones de arquitectura (ADR)

Cada ADR registra una decisión, su contexto y sus consecuencias. AGENTS.md exige un ADR para cada decisión de arquitectura o de seguridad.

| N.º | Decisión | Estado |
| --- | --- | --- |
| [0001](0001-stack-nuxt-y-servicio-ia.md) | Nuxt 4 para web, BFF y API de datos; servicio Python para IA | Modificada por 0013 |
| [0002](0002-autenticacion-bff-oidc.md) | Autenticación con BFF OIDC y tokens en el servidor | Aceptada |
| [0003](0003-zona-app-sin-ssr.md) | La zona `/app` no usa SSR | Aceptada |
| [0004](0004-imagenes-de-contenedor.md) | Imágenes de contenedor fijadas por digest; DHI en producción | Aceptada |
| [0005](0005-cola-de-jobs-procrastinate.md) | Cola de jobs con Procrastinate en PostgreSQL | Reemplazada por 0013 |
| [0006](0006-pnpm-11-y-cuarentena.md) | pnpm 11 y cuarentena de dependencias de 7 días | Aceptada |
| [0007](0007-proyectos-catalogo-compartido.md) | Los proyectos son un catálogo compartido | Reemplazada por 0012 |
| [0008](0008-rate-limiting-propio.md) | Rate limiting propio con Valkey y proxies de confianza | Aceptada |
| [0009](0009-privilegios-postgresql.md) | Roles de PostgreSQL por servicio y privilegio CREATE para migraciones | Reemplazada por 0013 |
| [0010](0010-desarrollo-en-docker.md) | Entorno de desarrollo completo en Docker con hot reload (`make dev`) | Aceptada |
| [0011](0011-ola1-datos-simulados-y-modo-mock.md) | Datos simulados y modo mock para los dashboards de la Ola 1 | Reemplazado por 0020 |
| [0012](0012-retiro-proyectos-y-analisis-ia.md) | Retiro de los módulos Proyectos y Análisis IA | Aceptada |
| [0013](0013-retiro-postgresql-y-servicio-ia.md) | Retiro de PostgreSQL y del servicio de IA | Aceptada |
| [0014](0014-tests-de-handlers-con-vitest.md) | Tests de handlers con Vitest y h3 | Aceptada |
| [0016](0016-simulador-en-el-monorepositorio.md) | Simulador de cámaras y borde en el monorepositorio (`apps/simulator`, solo desarrollo) | Aceptada |
| [0017](0017-renderizador-propio-en-typescript.md) | Renderizador propio por software en TypeScript | Aceptada |
| [0018](0018-protocolo-borde-nube.md) | Protocolo entre el borde y la nube: MQTT 5 con mTLS, comandos firmados y evidencia por HTTPS | Aceptada para el simulador. Contrato en borrador v0.2 (ADR 0020); pendiente de BHP Technology para producción |
| [0019](0019-video-en-vivo-por-webrtc-y-rele.md) | Video en vivo por WebRTC con un relé de medios, PTZ y snapshots por comandos firmados (modo `sim`) | Propuesta |
| [0020](0020-fuente-unica-de-datos-y-almacen.md) | El mundo simulado como única fuente de datos de la aplicación, con almacén y semilla de desarrollo | Aceptada |

Nota: el ADR 0015 (videos sintéticos) está en la rama `feat/ola1-videos-sinteticos`, que no está fusionada. Por eso falta en este índice y en `docs/adr/`. Desde el ADR 0020 la aplicación no lee videos sintéticos: `infra/ola1-media`, `make media` y las variables de la carpeta de medios se eliminaron. Si el ADR 0015 se fusiona, debe quedar como reemplazado por el ADR 0020.
