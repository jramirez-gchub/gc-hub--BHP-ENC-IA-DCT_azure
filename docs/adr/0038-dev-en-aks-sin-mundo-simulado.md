# 0038. Ambiente DEV en AKS sin el mundo simulado, con evidencia persistente y respaldo diario

- Estado: Propuesta. Solo para el ambiente DEV. Cambia las decisiones 4, 16, 17, 18 y 20 del ADR 0032 y parte de la decisión 8 del ADR 0035.
- Fecha: 2026-12-17
- Relacionado: [0020](0020-fuente-unica-de-datos-y-almacen.md) (mundo simulado), [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (SQL Server), [0032](0032-ambiente-dev-con-simulacion-en-aks.md) (ambiente DEV), [0033](0033-borde-real-hss-edge-sobre-camera-lab.md) (`hss-edge`), [0035](0035-exposicion-del-borde-en-aks-dev.md) (puertos del borde).

## Contexto

El ambiente DEV de AKS mezclaba 10 puntos simulados con `P-11`, el borde `hss-edge` de la oficina. Los indicadores, los reportes y el historial mezclaban los 2 orígenes. La aplicación mostraba siempre "Datos simulados".

Además, `/evidence` era un volumen en memoria. Cada despliegue borraba las fotos. SQL Server no tenía respaldos.

El usuario decidió reutilizar DEV sin el mundo simulado, y vaciar la base después de un respaldo.

## Decisión

1. El mundo simulado no corre en AKS. Salen de `infra-azure/` el simulador, `link` (Toxiproxy) y `mediamtx` (cámaras virtuales), con sus Services, NetworkPolicies y secretos. `make dev` y el simulador local no cambian.
2. `web` corre sin `NUXT_TOWER_SEED_DIR`. El historial simulado no entra. `P-11` crea su punto con su inventario.
3. `web` corre sin `NUXT_TOWER_RELEASE_DIR`. El simulador escribía ese catálogo de versiones del borde. Publicar una versión responde 503.
4. `scripts/check_no_simulation.py` revisa los manifiestos en el stage `Validate`. Tiene una lista cerrada de workloads. Falla también con una carpeta de semilla, con la imagen del simulador fuera del Job `pki` o con un punto distinto de `P-11`. Detecta errores: no detiene a una persona que cambia también el script.
5. El Job `pki` conserva la imagen del simulador, solo para ejecutar `pki-init.ts`. Emite solo el certificado de `P-11`, sin identidades de prueba. Un juego vigente se conserva, con la misma CA, y `pki-init.ts` borra de él las identidades de los demás puntos y las de prueba. Así `P-11` no pierde su conexión.
6. `/evidence` usa la carpeta `evidence` del volumen `shared` (uid 1000, modo 0700). La cuota es 20 GB.
7. El CronJob `mssql-backup` hace un respaldo completo diario de `gchub` a las 07:00 UTC y lo comprueba con `RESTORE VERIFYONLY`. Quedan 7 copias, en la carpeta `mssql-backup` del volumen `shared`. `BACKUP_LABEL` crea una copia con nombre propio, fuera de la rotación.
8. El respaldo usa `COPY_ONLY`. La base usa el modelo de recuperación `FULL` y nadie respalda el log. Un respaldo completo normal inicia una cadena de log, y el log crece sin límite.
9. La marca "Datos simulados" se apaga solo si no hay semilla y todos los puntos son reales (`NUXT_TOWER_REAL_POINT_IDS`), también los no activados. Sin puntos, la marca queda encendida. Los reportes PDF y XLSX de un servidor de desarrollo dicen siempre que no son evidencia de aceptación.
10. **Sigue vigente la regla de los ADR 0032 y 0035: ninguna cámara muestra personas reales en DEV.** El ambiente conserva el IdP de prueba, `nuxt dev`, la lista de IP y RTSP sin TLS.

## Alternativas descartadas

- Un ambiente `staging` nuevo: deja DEV intacto, pero necesita otro nodo, IP y discos. El usuario eligió reutilizar DEV.
- Dejar `replicas: 0` a mano: el próximo despliegue enciende el simulador otra vez.
- Borrar solo las filas simuladas: toca todas las tablas, también la auditoría, que es de solo inserción (ADR 0025).
- Un disco de Azure para `/evidence`: es otro recurso con costo. El volumen `shared` tiene 100 GiB y usaba 10 MiB.

## Consecuencias

- DEV no reproduce `make dev`. Las pruebas con 10 puntos se hacen en el equipo local.
- La evidencia y los respaldos quedan en el mismo ambiente. Borrar el espacio de nombres borra la base, la evidencia y los respaldos.
- Los respaldos contienen la auditoría y los nombres de usuario. Solo los pods que montan su carpeta los leen: `mssql` y el Job `pki` (root).
- Riesgo aceptado: la marca indica el dispositivo, no el origen de la imagen. `hss-edge` no distingue el doble de `visionkit` del paquete real (ADR 0033). Si la oficina conecta `P-11` con el doble o con la fuente `fake`, la Torre muestra "Datos reales".
- Riesgo aceptado: una copia anterior de la llave de `P-01` a `P-10` sirve hasta el fin de su certificado (30 días como máximo), solo desde `EDGE_ALLOWED_CIDRS`. Un juego nuevo de la PKI la invalida, pero desconecta a `P-11` hasta copiar su carpeta.
- Riesgo aceptado: `mssql-backup` usa `sa`, igual que `db-init`. Un login con `db_backupoperator` reduce el permiso. Queda pendiente.
- NFS no cifra el tráfico dentro de la red virtual. Se acepta solo sin personas reales.
- La purga de 60 días no existe. Al llegar a la cuota, `web` responde 507 a las subidas.
- El despliegue no borra los recursos retirados: una persona los borra (`infra-azure/README.md`).
- El broker guarda los inventarios retenidos de `P-01` a `P-10`. Hay que vaciarlo junto con la base. Si no, esos puntos aparecen otra vez.

## Pendiente

- Copiar los respaldos fuera del ambiente y definir RPO y RTO.
- Login propio para `mssql-backup`, sin `sysadmin`.
- Purga de retención de la evidencia.
- Login con Entra ID y RTSPS, antes de cualquier imagen con personas reales.
