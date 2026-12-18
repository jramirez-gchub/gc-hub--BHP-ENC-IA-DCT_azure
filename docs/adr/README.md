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
| [0011](0011-ola1-datos-simulados-y-modo-mock.md) | Datos simulados y modo mock para los dashboards de la Torre de Control HSS | Reemplazado por 0020 |
| [0012](0012-retiro-proyectos-y-analisis-ia.md) | Retiro de los módulos Proyectos y Análisis IA | Aceptada |
| [0013](0013-retiro-postgresql-y-servicio-ia.md) | Retiro de PostgreSQL y del servicio de IA | Aceptada. Su "Pendiente" de base de datos lo resuelve 0025 |
| [0014](0014-tests-de-handlers-con-vitest.md) | Tests de handlers con Vitest y h3 | Aceptada |
| [0016](0016-simulador-en-el-monorepositorio.md) | Simulador de cámaras y borde en el monorepositorio (`apps/simulator`, solo desarrollo) | Aceptada |
| [0017](0017-renderizador-propio-en-typescript.md) | Renderizador propio por software en TypeScript | Aceptada |
| [0018](0018-protocolo-borde-nube.md) | Protocolo entre el borde y la nube: MQTT 5 con mTLS, comandos firmados y evidencia por HTTPS | Aceptada para el simulador. Contrato en borrador v0.2 (ADR 0020); pendiente de BHP Technology para producción |
| [0019](0019-video-en-vivo-por-webrtc-y-rele.md) | Video en vivo por WebRTC con un relé de medios, PTZ y snapshots por comandos firmados (modo `sim`) | Propuesta |
| [0020](0020-fuente-unica-de-datos-y-almacen.md) | El mundo simulado como única fuente de datos de la aplicación, con almacén y semilla de desarrollo | Aceptada. Modificada por 0025 |
| [0021](0021-exportacion-de-evidencia-con-marca-de-agua.md) | Exportación de evidencia con marca de agua generada en el navegador | Aceptada. Modificada por 0025 |
| [0022](0022-reportes-pdf-y-xlsx-propios.md) | Reportes PDF y XLSX de P8 con generadores propios, sin dependencias | Aceptada |
| [0023](0023-cuerpo-de-error-y-correlacion.md) | Cuerpo de error genérico, ID de correlación y sesión sin cookie para peticiones anónimas | Aceptada |
| [0024](0024-camaras-por-rol.md) | Cámaras por rol (panorámica y PTZ) y contrato v2 | Propuesta |
| [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) | SQL Server como registro durable, Kysely como acceso a datos y el almacén en memoria como modelo de lectura | Aceptada |
| [0026](0026-jobs-del-ci-por-tipo-de-cambio.md) | Jobs del CI según el tipo de cambio y escaneo diario de contenedores | Aceptada |
| [0027](0027-valkey-y-licencias-del-nucleo.md) | Valkey como almacén de sesiones y licencia propietaria del núcleo GC-HUB | Aceptada |
| [0028](0028-actualizacion-del-borde.md) | Actualización del borde: versión deseada firmada, descarga de salida y A/B con vuelta atrás | Aceptada para el simulador; pendiente de validar en el equipo real |
| [0029](0029-nombre-torre-de-control-hss.md) | Nombre "Torre de Control HSS": se retira "Ola 1" del sistema | Aceptada |
| [0030](0030-nombres-de-bases-de-datos-y-aks.md) | Despliegue del PoV en Azure de BHP: nombres, base de datos, AKS y red | Propuesta |
| [0031](0031-pruebas-de-navegador-con-playwright.md) | Pruebas de navegador con Playwright, selección por cambios y límite de la API en desarrollo | Aceptada |
| [0032](0032-ambiente-dev-con-simulacion-en-aks.md) | Ambiente DEV con el mundo simulado en AKS y despliegue con Azure DevOps | Aceptada para DEV. Modificada por 0038 |
| [0033](0033-borde-real-hss-edge-sobre-camera-lab.md) | Borde real: `hss-edge` en Python sobre `camera-lab`, con un doble de `visionkit` en desarrollo | Propuesta |
| [0034](0034-episodios-recorrido-y-ocupacion-anonima.md) | Hallazgos por episodio, recorrido anónimo del episodio y mapa de calor de ocupación | Propuesta |
| [0035](0035-exposicion-del-borde-en-aks-dev.md) | Puertos del borde en el ambiente DEV de AKS, solo desde la oficina | Propuesta |
| [0036](0036-api-de-entrada-del-borde.md) | API de entrada del borde: `hss-edge` recibe los datos de la percepción por HTTP local | Propuesta |
| [0037](0037-calibracion-mlac-y-apuntar-con-un-clic.md) | Calibración MLAC y apuntar la PTZ con un clic desde la Torre (contrato 2.2) | Propuesta |
| [0038](0038-dev-en-aks-sin-mundo-simulado.md) | Ambiente DEV en AKS sin el mundo simulado, con evidencia persistente y respaldo diario | Propuesta |

Nota: los ADR 0001 a 0028 usan el nombre anterior "Ola 1" (ADR 0029).

Nota: el número 0015 no está en este índice. Lo usó un ADR sobre videos sintéticos en la rama `feat/ola1-videos-sinteticos`, que se eliminó el 2026-11-13 sin fusionar (decisión del usuario). Desde el ADR 0020 la aplicación no usa videos pregrabados: el simulador dibuja la evidencia. El PR #4 (`feat/ola1-contrato-borde`, commit `3fecba0`) también usó el número 0015, para un contrato de datos borde-torre. Ese PR nunca llegó a `main`. El ADR 0024 lo reemplaza.
