# Seguridad de la infraestructura de datos y de ejecución de GC-HUB (estado a diciembre de 2026)

Alcance: Azure SQL Database, SQL Server 2025, Kysely, tedious y tarn, Valkey, contenedores, secretos en Azure, respaldos e inmutabilidad, logs y SIEM. No cubre la aplicación web, OIDC, CI/CD, IoT ni temas legales.

Fecha de la investigación: 2026-12-04. Hice 18 llamadas de búsqueda y lectura. Algunas fuentes son secundarias; cada caso está marcado.

---

## 1. Azure SQL Database: línea base de seguridad para una aplicación con auditoría y evidencia

### Takeaway
Microsoft recomienda Entra ID con managed identity para la aplicación, acceso solo por private endpoint, TLS 1.2 como mínimo, TDE, Auditing hacia almacenamiento restringido o inmutable, Defender for SQL y Ledger para evidencia a prueba de manipulación. Para GC-HUB, Ledger (tablas append-only) y LTR inmutable son los controles más relevantes para la auditoría y la evidencia.

### Cited Findings

Autenticación e identidad
- Microsoft recomienda Entra ID para la gestión central de identidades. Las personas y las aplicaciones usan principales de Entra (usuarios y service principals). Los permisos se asignan por grupos de Entra mapeados a usuarios contenidos de la base de datos. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Para aplicaciones, la guía dice "Minimize the use of password-based authentication for applications" y "Enable Azure Managed Identity" (system-assigned o user-assigned). — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Si una contraseña no se puede evitar, la guía indica guardarla en Azure Key Vault. La autenticación SQL queda solo para aplicaciones heredadas. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Los permisos de Azure RBAC no se aplican dentro de la base de datos. Hay que crearlos con permisos SQL. La autenticación de Entra queda en los audit logs de Azure SQL, no en los sign-in logs de Entra. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Existe la política integrada "Azure SQL Database should have Microsoft Entra-only authentication enabled" (efectos Audit, Deny, Disabled; Audit por defecto). Hay una variante "during creation". Un administrador puede desactivar Entra-only después de crear el servidor; el servidor queda no conforme. — [Azure Policy for Entra-only auth](https://learn.microsoft.com/azure/azure-sql/database/authentication-azure-ad-only-authentication-policy); [Policy reference](https://learn.microsoft.com/en-us/azure/azure-sql/database/policy-reference)

Mínimo privilegio y separación de funciones
- Cualquier miembro de `db_owner` puede cambiar TDE o el SLO. No es posible restringir los permisos de `db_owner`. Se debe otorgar con cuidado y compensar con Auditing. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Para separar al dueño de los datos del dueño de seguridad, la guía propone TDE con customer-managed keys en Key Vault y Always Encrypted con separación de roles. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- La guía recomienda un grupo de Entra separado para los administradores de cada servidor y monitorear los cambios de pertenencia a grupos. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

Red
- El valor por defecto de "Public network access" es Disable. Con Disable, solo se aceptan conexiones por private endpoint (error 47073 en otro caso) y no se pueden editar reglas de firewall (error 42101). — [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings)
- La guía indica: "Allow Access to Azure services" en OFF, VNet service endpoints, VNet firewall rules y Private Link. Con endpoint público, restringir por reglas de IP. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Mitigación de exfiltración: Allow Azure Services en OFF, regla de VNet solo para la subred de la aplicación y Private Link. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

TLS
- La versión mínima de TLS más baja que Azure SQL Database acepta es TLS 1.2. TLS 1.0 y 1.1 están retirados (fin de soporte el 31 de agosto de 2025). Desde noviembre de 2024 no se puede configurar un mínimo menor que 1.2. — [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings)
- El valor por defecto acepta TLS 1.2 y superior. Después de fijar un mínimo, no se puede volver al valor por defecto. Un cliente con TLS menor recibe el error 47072. — [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings)
- Azure SQL Database acepta TLS 1.3 cuando el cliente usa TDS 8.0. — [TLS 1.3 en SQL Server](https://learn.microsoft.com/sql/relational-databases/security/networking/tls-1-3); [TDS 8.0](https://learn.microsoft.com/sql/relational-databases/security/networking/tds-8)
- El audit log registra `client_tls_version_name`, útil para detectar clientes con TLS antiguo. — [Connectivity settings](https://learn.microsoft.com/en-us/azure/azure-sql/database/connectivity-settings)

Cifrado en reposo y en uso
- TDE con service-managed keys está activo por defecto en toda base creada después de 2017. La base `master` no se cifra con TDE: no guardar datos sensibles allí. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Always Encrypted protege datos en uso frente a DBA y administradores de la nube. No reemplaza a TDE ni a TLS. Reduce la funcionalidad de las consultas y no funciona con Dynamic Data Masking. El driver guarda en caché las claves de columna por aplicación. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

Ledger (evidencia a prueba de manipulación)
- Ledger existe en SQL Server 2022 y posteriores, Azure SQL Database y Azure SQL Managed Instance. Usa hashes SHA-256 en árboles de Merkle y encadena bloques. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- Las tablas ledger append-only bloquean UPDATE y DELETE "at the API level". Microsoft las indica para patrones de solo inserción, por ejemplo SIEM. Las tablas updatable guardan la versión anterior en una tabla de historial. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- Los database digests se guardan fuera de la base, en Azure Blob Storage con políticas de inmutabilidad, en Azure Confidential Ledger o en WORM local. Ledger puede generarlos y guardarlos de forma automática. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- Ledger no impide que un administrador del equipo edite los archivos de datos. Garantiza que la verificación detecta la manipulación. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- Una ledger database solo contiene tablas ledger y no se puede convertir a base normal después de crearla. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)

Auditoría y detección
- Microsoft recomienda Microsoft Defender for SQL y Azure SQL Auditing hacia Storage, Log Analytics o Event Hubs. La política por defecto registra todas las acciones; se recomienda definir grupos de acciones para controlar el volumen. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- "Secure audit logs": restringir el acceso a la cuenta de Storage de los audit logs para separar al DBA del auditor. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- La guía recomienda SQL Vulnerability Assessment y Data Discovery & Classification para rastrear el acceso a datos sensibles. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

### Inferences
- Para GC-HUB, la tabla `tower.audit_entry` y `tower.evidence_export` son candidatas a tablas ledger append-only. Hoy el control "solo inserción" depende de GRANT a `gchub_app`; un `db_owner` o `gchub_owner` puede alterar filas sin dejar rastro. Ledger agrega detección criptográfica frente a ese actor.
- Ledger existe en SQL Server 2025 (Docker), así que el mismo esquema se puede probar en desarrollo y CI. Hay que verificar que tedious y Kysely manejan las columnas ocultas que Ledger agrega (no verificado).
- El usuario `gchub_app` con contraseña SQL contradice la recomendación de managed identity en producción. La separación owner/app se mantiene igual con identidades de Entra.

### Gaps
- No leí la línea base formal "Azure security baseline for Azure SQL Database" del Microsoft cloud security benchmark (MCSB v2). Los controles de arriba vienen del playbook de seguridad de Azure SQL.
- No confirmé si las tablas ledger de SQL Server en contenedor Linux tienen limitaciones propias, ni el impacto en rendimiento.
- No verifiqué precios ni disponibilidad de Defender for SQL por región (Chile Central).

---

## 2. SQL Server 2025: funciones nuevas de seguridad y endurecimiento del contenedor

### Takeaway
SQL Server 2025 agrega TLS 1.3 con TDS 8.0 en más componentes, PBKDF2 por defecto para hashes de contraseña, política de contraseñas propia en Linux y respaldo a blob inmutable. La managed identity de Entra solo funciona con Azure Arc. El contenedor oficial corre como usuario no root desde SQL Server 2019.

### Cited Findings
- Funciones de seguridad nuevas: invalidación de la security cache por login, padding OAEP para RSA, PBKDF2 para hashes de contraseña por defecto (alineado con NIST SP 800-63b), managed identity con Entra (requiere Azure Arc), backup a URL con managed identity (Arc), EKM con Key Vault por managed identity (Arc), logins de Entra con `WITH OBJECT_ID`, política de contraseñas propia en Linux. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- TLS 1.3 con TDS 8.0 se extiende a SQL Server Agent, sqlcmd, bcp, SQL Writer, CEIP, PolyBase, availability groups, FCI, linked servers, replicación y log shipping. La sección Linux lista "Support for TLS 1.3". — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- SQL Server 2025 tiene "breaking changes" en linked servers, replicación, log shipping y PolyBase relacionados con el cifrado. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- Backup a blob inmutable: disponible con backup a URL. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- TDS 8.0 exige cifrado desde el primer paquete, incluida la fase prelogin (`Encrypt=Strict`). — [TDS 8.0](https://learn.microsoft.com/sql/relational-databases/security/networking/tds-8); [Tech Community: Secure by default](https://techcommunity.microsoft.com/blog/sqlserver/secure-by-default-what’s-new-in-sql-server-2025-security/4424340)
- Con "Force Strict Encryption" en No, el servidor acepta aún clientes TDS 7.x. — [TDS 8.0](https://learn.microsoft.com/sql/relational-databases/security/networking/tds-8) (fuente secundaria adicional: respuesta de Microsoft Q&A, no verificada)
- Los contenedores de SQL Server 2019 y posteriores inician como no root. Si se monta un volumen en `/var/opt/mssql`, el usuario no root necesita permisos sobre él. Correr como root es posible pero menos seguro. — [Secure SQL Server Linux containers](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-docker-container-security)
- Hay disponible `tmpfs` para `tempdb` en Linux. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- Fixed server roles como `##MS_ServerSecurityStateReader##` y `##MS_DatabaseConnector##` reemplazan políticas de Purview discontinuadas. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)

### Inferences
- El contenedor de desarrollo y CI puede activar "Force Strict Encryption" para probar la misma ruta TDS 8.0 que se use en Azure SQL. Esto exige un certificado válido en el contenedor.
- Las funciones de managed identity de SQL Server 2025 no aplican al contenedor Docker (requieren Arc). En desarrollo, los logins SQL siguen siendo la única opción práctica; esto es aceptable si nunca llegan a producción.
- `sp_invoke_external_rest_endpoint` y `CREATE EXTERNAL MODEL` son superficie nueva de SSRF desde la base. Conviene confirmar que `gchub_app` no tiene permisos sobre ellos (no verificado).

### Gaps
- No encontré una lista de CVE de SQL Server 2025 de 2025 a 2026. No revisé las Cumulative Updates de seguridad.
- No verifiqué el usuario exacto (UID 10001, `mssql`) de la imagen 2025; la fuente oficial lo afirma de forma general para 2019 y posteriores.

---

## 3. Kysely, tedious y tarn: inyección SQL, opciones de conexión y avisos

### Takeaway
Kysely tuvo varios avisos de inyección SQL en 2026 (rutas JSON y escape de literales). Los avisos afectan sobre todo a los dialectos MySQL, PostgreSQL y SQLite, y se corrigen en 0.28.14 o posterior. tedious soporta TDS 8.0 con `encrypt: 'strict'`; en ese modo `trustServerCertificate` no omite la validación.

### Cited Findings
- CVE-2026-32763 (GHSA-wmrf-hv6w-mr66): inyección por nombres de claves JSON en `.key()` o `.at()`; afecta MySQL y SQLite; corregido en 0.28.12. — [OSV GHSA-wmrf-hv6w-mr66](https://osv.dev/vulnerability/GHSA-wmrf-hv6w-mr66); [NVD CVE-2026-32763](https://nvd.nist.gov/vuln/detail/CVE-2026-32763)
- CVE-2026-33468: `DefaultQueryCompiler.sanitizeStringLiteral()` solo duplica comillas simples y no escapa barras invertidas; corregido en 0.28.14. — [GitLab Advisory CVE-2026-33468](https://advisories.gitlab.com/npm/kysely/CVE-2026-33468/); [Snyk](https://security.snyk.io/vuln/SNYK-JS-KYSELY-15763566)
- GHSA-fr9j-6mvq-frcv: bypass de escape con barra invertida en claves de rutas JSON en MySQL; introducido en 0.28.12, corregido en 0.28.14. — [OSV GHSA-fr9j-6mvq-frcv](https://osv.dev/vulnerability/GHSA-fr9j-6mvq-frcv)
- GHSA-8cpq-38p9-67gx: inyección en MySQL por valores pasados a `CreateIndexBuilder.where()` o `CreateViewBuilder.as()`. — [OSV GHSA-8cpq-38p9-67gx](https://osv.dev/vulnerability/GHSA-8cpq-38p9-67gx)
- CVE-2026-44635 (GHSA-pv5w-4p9q-p3v2): inyección por recorrido de rutas JSON en MySQL, PostgreSQL y SQLite; la fuente revisó la versión 0.28.16. No encontré la versión corregida. — [GitLab Advisory CVE-2026-44635](https://advisories.gitlab.com/npm/kysely/CVE-2026-44635/); [OSV GHSA-pv5w-4p9q-p3v2](https://osv.dev/vulnerability/GHSA-pv5w-4p9q-p3v2). Las fuentes se contradicen sobre si PostgreSQL está afectado (OSV de GHSA-wmrf dice que no).
- Lista completa de avisos de Kysely: [GitLab Advisory Database: kysely](https://advisories.gitlab.com/pkg/npm/kysely)
- tedious 20.4.3 soporta TDS 8.0 en SQL Server 2022 y posteriores con `encrypt: 'strict'`. Strict exige un certificado de servidor válido; `trustServerCertificate` no omite la validación en este modo. — [README de tedious 20.4.3](https://unpkg.com/tedious@20.4.3/README.md)
- Los drivers de Microsoft tratan `TrustServerCertificate` como false en modo strict. — [Encryption and certificate validation (ADO.NET)](https://learn.microsoft.com/en-us/sql/connect/ado-net/encryption-and-certificate-validation)

### Inferences
- GC-HUB usa Kysely 0.29.9, posterior a 0.28.14 y 0.28.16; los avisos de 2026 listados parecen corregidos, salvo CVE-2026-44635 cuya versión corregida no confirmé. Ninguno de los avisos encontrados menciona el dialecto MSSQL; aun así, el patrón de riesgo (claves JSON y literales compilados por `sanitizeStringLiteral`) aplica a cualquier dialecto que compile literales en lugar de parámetros.
- Los avisos muestran que el riesgo de Kysely no está solo en `sql.raw`: rutas JSON (`.key()`, `.at()`, `->$`) y builders DDL (`CreateIndexBuilder.where`, `CreateViewBuilder.as`) compilan valores como literales. Una regla de ESLint que solo prohíbe `sql.raw`, `sql.lit`, `sql.id`, `sql.ref`, `sql.table` y `db.dynamic` no cubre estas APIs.
- La configuración actual del repositorio (`encrypt: true`, `trustServerCertificate: false`) usa TDS 7.x con TLS. `encrypt: 'strict'` daría TDS 8.0, TLS 1.3 y cifrado del prelogin. Hay que confirmar que la versión de tedious del repositorio (20.3.10) ya tiene esa opción (el README confirmado es de 20.4.3).

### Gaps
- No encontré avisos de seguridad (GHSA o CVE) para tedious ni para tarn de 2024 a 2026. No significa que no existan: no hice una búsqueda dedicada en GitHub Advisories para tedious.
- No confirmé si el dialecto MSSQL de Kysely está afectado por CVE-2026-44635 ni la versión corregida.
- No confirmé la versión mínima de tedious que agregó `encrypt: 'strict'`.

---

## 4. Valkey 9.x y Redis: endurecimiento y CVE de 2025 a 2026

### Takeaway
Valkey está diseñado para clientes confiables en redes confiables. Los controles base son ACL con usuarios nombrados, TLS, bind a interfaces privadas, usuario no root y sin exposición a redes no confiables. Hubo varios CVE graves de 2025 a 2026 (RCE en Lua y DoS sin autenticación); la versión de parche importa más que la versión mayor.

### Cited Findings
Controles
- "Valkey is designed to be accessed by trusted clients inside trusted environments." Se debe aislar con firewall y bind a la interfaz necesaria. — [Valkey security](https://valkey.io/topics/security/)
- Protected mode limita una instancia sin contraseña a loopback, pero el administrador lo puede desactivar; no debe ser el único control. — [Valkey security](https://valkey.io/topics/security/)
- Las ACL son "the recommended authentication method". `requirepass` es heredado: una sola contraseña compartida, guardada en texto plano en la configuración. — [Valkey security](https://valkey.io/topics/security/)
- `AUTH` viaja sin cifrar sin TLS. Valkey soporta TLS para clientes, replicación y bus de clúster. — [Valkey security](https://valkey.io/topics/security/)
- No construir scripts Lua con texto de fuentes no confiables. `SORT` no está aleatorizado y admite ataques de complejidad. — [Valkey security](https://valkey.io/topics/security/)
- Valkey no necesita root; debe correr con un usuario `valkey` sin privilegios. — [Valkey security](https://valkey.io/topics/security/)

CVE
- CVE-2025-49844 ("RediShell"): use-after-free en Lua que permite RCE a un usuario autenticado; afecta a todas las versiones de Redis y Valkey con Lua; divulgado el 3 de octubre de 2025. — [NVD CVE-2025-49844](https://nvd.nist.gov/vuln/detail/CVE-2025-49844); [OSV BIT-valkey-2025-49844](https://osv.dev/vulnerability/BIT-valkey-2025-49844)
- Versiones de Valkey corregidas para CVE-2025-49844: 7.2.11, 8.0.6 y 8.1.4. Debian lista 9.1.4-1 como corregida en forky y sid. — [OSV BIT-valkey-2025-49844](https://osv.dev/vulnerability/BIT-valkey-2025-49844); [Debian tracker](https://security-tracker.debian.org/tracker/CVE-2025-49844)
- Valkey 8.1.4 (octubre de 2025) corrigió también CVE-2025-46817, CVE-2025-46818 y CVE-2025-46819 (desbordamiento de enteros en Lua, script que corre en el contexto de otro usuario). — [LWN (aviso de Fedora)](https://lwn.net/Articles/1043452); [Fedora update](https://bodhi.fedoraproject.org/updates/FEDORA-2025-fd6619a49f)
- Febrero de 2026: CVE-2026-21864 (DoS remoto por `RESTORE` mal formado) y CVE-2026-27623 (DoS sin autenticación por petición RESP mal formada); corregidos en 9.0.2, 8.1.6, 8.0.7 y 7.2.12. — [Percona: Security Advisory, CVEs affecting Valkey](https://www.percona.com/blog/security-advisory-a-series-of-cves-affecting-valkey/)
- CVE-2026-21863: DoS remoto por mensaje mal formado del bus de clúster; corregido en 9.0.3. — [Percona](https://www.percona.com/blog/security-advisory-a-series-of-cves-affecting-valkey/) (fuente secundaria)
- Julio de 2026: CVE-2026-56684 (use-after-free en TLS) y CVE-2026-63639 (manejo de streams en RDB); OSV lista como corregidas 8.1.9, 8.0.10, 9.0.5 y 9.1.1. — [OSV CVE-2026-63639](https://osv.dev/vulnerability/CVE-2026-63639); [BellSoft CVE-2026-56684](https://docs.bell-sw.com/security/cves/CVE-2026-56684)
- Una sola fuente secundaria menciona avisos posteriores (GHSA-3885-pq5f-788j, use-after-free en client eviction, corregido en 9.1.4; GHSA-f4q9-j22m-xqq9, heap overflow en cluster publish, corregido en 9.1.3). No los confirmé. — [computingforgeeks (no verificado)](https://computingforgeeks.com/?p=192633)
- Lista oficial de avisos: [valkey-io/valkey security advisories](https://github.com/valkey-io/valkey/security/advisories)

Opciones administradas en Azure
- Azure Managed Redis usa Entra ID (managed identity) por defecto en cachés nuevas. Se pueden desactivar las access keys; al hacerlo, se cortan todas las conexiones existentes. El token de Entra va como contraseña y el object ID como usuario; el cliente debe renovarlo antes de que expire. — [Azure Managed Redis: Entra for authentication](https://learn.microsoft.com/en-us/azure/redis/entra-for-authentication)
- Azure Cache for Redis tiene un calendario de retiro anunciado para todos los SKU; Microsoft recomienda migrar a Azure Managed Redis. No confirmé la fecha exacta. — [Azure Cache for Redis: Entra auth](https://learn.microsoft.com/en-us/azure/azure-cache-for-redis/cache-azure-active-directory-for-authentication)

### Inferences
- Para un almacén de sesiones, la aplicación no necesita Lua, `KEYS`, `FLUSHALL`, `CONFIG`, `DEBUG` ni `MODULE`. Un usuario ACL con solo los comandos de sesión (`GET`, `SET`, `DEL`, `EXPIRE`, etc.) y un patrón de claves (`~sess:*`) elimina la superficie de CVE-2025-49844 y de `RESTORE` (CVE-2026-21864), aun antes de parchear. El usuario `default` debe quedar desactivado.
- Valkey 9.1 debe estar en la última versión de parche (al menos 9.1.1 por la fuente OSV; posiblemente 9.1.4 si la fuente secundaria es correcta). La etiqueta de imagen fijada con digest debe actualizarse con cada aviso.
- Si se usa Azure Managed Redis en producción, la aplicación debe soportar autenticación con token de Entra y renovación. Hay que verificar que el cliente Node del proyecto lo soporta.
- Para sesiones: sin persistencia, un reinicio cierra todas las sesiones (aceptable y más seguro). Con persistencia (RDB/AOF), los archivos guardan los tokens OAuth del BFF en disco; deben quedar en un volumen cifrado y con permisos restringidos. Una política de expulsión `allkeys-*` puede borrar sesiones válidas; `volatile-ttl` o `noeviction` evitan expulsiones silenciosas. Esta inferencia no tiene fuente oficial en esta investigación.

### Gaps
- No leí la documentación de ACL de Valkey (categorías `@dangerous`, `@scripting`) ni la directiva `rename-command`.
- No confirmé si Azure Managed Redis ofrece un motor Valkey.
- Las versiones de corrección de 2026 vienen en parte de fuentes secundarias con fechas inconsistentes. Hay que confirmarlas en el repositorio oficial de avisos.

---

## 5. Seguridad de contenedores y del runtime de Node.js

### Takeaway
OWASP y NIST SP 800-190 coinciden: usuario no root, `cap_drop: ALL`, `no-new-privileges`, sistema de archivos de solo lectura, seccomp por defecto, límites de recursos, secretos fuera de variables de entorno, sin socket de Docker, escaneo continuo, SBOM y firma. El permission model de Node es estable pero no es una frontera de seguridad.

### Cited Findings
Reglas de OWASP Docker Security Cheat Sheet
- Regla 0: mantener host y Docker actualizados; reconstruir y volver a desplegar imágenes, porque los contenedores en marcha no se parchean. — [OWASP Docker Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 1: no exponer `/var/run/docker.sock`; montarlo de solo lectura no limita la API. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 2: usuario no root (`USER` en el Dockerfile o `-u`). — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 3: `--cap-drop all` y agregar solo lo necesario; nunca `--privileged`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 4: `--security-opt=no-new-privileges`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 5 y 5a: redes propias para limitar la comunicación entre contenedores; Docker omite UFW; publicar puertos en `127.0.0.1`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 6: no desactivar el perfil por defecto de seccomp, AppArmor o SELinux. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 7: límites de memoria, CPU, reinicios, `nofile` y `nproc`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 8: `--read-only` (Compose: `read_only: true`), `--tmpfs` para escritura temporal y volúmenes `:ro`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 9: escanear imágenes en CI/CD y también en el registro y en producción. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 11: Docker en modo rootless. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 12: secretos con Docker secrets en vez de variables de entorno o imagen; en build, `RUN --mount=type=secret` y `.dockerignore`. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)
- Regla 13: procedencia, SBOM, firma de imágenes, registros confiables y comparar SBOM con vulnerabilidades nuevas. — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)

Node.js
- El permission model es estable desde v23.5.0 y v22.13.0. En Node 24.0.0 el flag pasó de `--experimental-permission` a `--permission`. — [Node.js v24 permissions](https://nodejs.org/download/release/latest-v24.x/docs/api/permissions.html); [Node.js 24.0.0 release](https://nodejs.org/blog/release/v24.0.0)
- `--permission` restringe `fs`, procesos hijos, `worker_threads`, addons nativos, WASI y el inspector. — [Node.js v24 permissions](https://nodejs.org/download/release/latest-v24.x/docs/api/permissions.html)
- El modelo no es una frontera de seguridad frente a código malicioso; no se hereda a procesos hijos ni a workers; los file descriptors existentes lo omiten. — [Node.js permissions (actual)](https://nodejs.org/api/permissions.html)
- Las versiones más nuevas agregan restricción de red y `--permission-audit` (registra sin bloquear). No confirmé `--allow-net` en Node 24. — [Node.js permissions (actual)](https://nodejs.org/api/permissions.html)

### Inferences
- El servicio `web` (Nitro) solo necesita escribir en `/tmp`; puede correr con `read_only: true`, `tmpfs: /tmp`, `cap_drop: [ALL]` y `no-new-privileges:true`. `mssql` necesita su volumen de datos y probablemente no tolera `read_only` sin ajustes.
- `--permission` con `--allow-fs-read` limitado al directorio de la aplicación reduce el impacto de un bug de lectura de archivos, pero un worker o proceso hijo lo omite. Es defensa en profundidad, no un control principal.
- En Azure, los secretos deben llegar como referencias de Key Vault o por managed identity, no como variables de entorno en texto plano en la definición del despliegue.

### Gaps
- No leí el texto de CIS Docker Benchmark ni de NIST SP 800-190 en esta sesión. Las reglas citadas vienen de OWASP.
- No verifiqué `--disallow-code-generation-from-strings` ni su compatibilidad con Nuxt/Vue en el servidor.
- No investigué cosign, Grype o Trivy en detalle; otro investigador cubre la cadena de suministro de CI/CD.
- No investigué cuál plataforma de Azure (App Service, Container Apps, AKS) da mejores controles de runtime.

---

## 6. Secretos en Azure: Key Vault, managed identity y rotación

### Takeaway
La opción preferida es no tener secretos: managed identity hacia Azure SQL, Redis y Key Vault. Si un secreto es inevitable, va en Key Vault con referencia sin versión y rotación con dueño y frecuencia definidos.

### Cited Findings
- Managed identity es el método de autenticación preferido; si no es posible, rotar las claves de forma periódica. — [Key Vault rotation tutorial](https://learn.microsoft.com/azure/key-vault/secrets/tutorial-rotation)
- En Container Apps, una referencia a Key Vault requiere managed identity con acceso al secreto (rol Key Vault Secrets User). — [Container Apps: manage secrets](https://learn.microsoft.com/en-us/azure/container-apps/manage-secrets)
- Con un URI sin versión, Container Apps obtiene la última versión del secreto. — [Container Apps: secrets app level](https://learn.microsoft.com/en-us/azure/container-apps/functions-secrets-app-level)
- App Service usa la última versión si la referencia no fija versión. — [App Service Key Vault references](https://learn.microsoft.com/en-in/azure/app-service/app-service-key-vault-references)
- Una guía de terceros indica que una revisión en marcha puede no recargar el secreto; propone una nueva revisión tras rotar y el patrón de dos secretos (activo y siguiente). — [Guía práctica de Container Apps (terceros)](https://yeongseon.github.io/azure-container-apps-practical-guide/operations/secret-rotation)
- La guía de Azure SQL indica Key Vault para contraseñas inevitables, con acceso por políticas. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

### Inferences
- Secretos de GC-HUB que siguen existiendo aun con managed identity: secreto del cliente OIDC (o certificado), clave de cifrado de la cookie de sesión y credenciales del borde. Todos son candidatos a Key Vault con rotación.
- La clave de sesión necesita rotación con doble clave (actual y anterior) para no cerrar todas las sesiones al rotar.

### Gaps
- No leí la guía oficial de Key Vault sobre soft-delete, purge protection, RBAC frente a access policies ni el aislamiento por red (private endpoint).

---

## 7. Respaldos, retención e inmutabilidad para la evidencia de auditoría

### Takeaway
Azure SQL Database da PITR de 1 a 35 días (7 por defecto) y LTR de hasta 10 años. Solo LTR admite inmutabilidad (WORM). Los audit logs y los digests de Ledger deben ir a almacenamiento inmutable.

### Cited Findings
- Backups automáticos: completo semanal, diferencial cada 12 o 24 horas y log cada 10 min aproximadamente. — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)
- PITR: 7 días por defecto, configurable de 1 a 35 días (Basic: 1 a 7). LTR: no activo por defecto, hasta 10 años. — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)
- Inmutabilidad: PITR "Not supported", geo-restore "Not supported", LTR "Supported". — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview); [Backup immutability](https://learn.microsoft.com/en-us/azure/azure-sql/database/backup-immutability)
- Redundancia por defecto: GRS. Geo-restore se desactiva con LRS o ZRS. Microsoft recomienda GZRS para máxima resiliencia. Hay una política de Azure para imponer residencia de datos. — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)
- Si se borra el servidor lógico, se pierden todas sus bases y no se pueden recuperar; los backups LTR sobreviven. — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)
- Los backups de bases con TDE quedan cifrados, incluidos los LTR. Todos los backups usan `CHECKSUM`. — [Automated backups](https://learn.microsoft.com/en-us/azure/azure-sql/database/automated-backups-overview)
- Para Auditing hacia blob inmutable: activar "Allow protected append writes" (Append blobs o Block and append blobs); el intervalo de retención del Storage debe ser menor que la retención de SQL Auditing. — [Azure SQL Auditing overview](https://learn.microsoft.com/en-us/azure/azure-sql/database/auditing-overview)
- Los digests de Ledger van a Blob con inmutabilidad o a Azure Confidential Ledger. — [Ledger overview](https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview)
- SQL Server 2025 hace backup a blob inmutable con backup a URL. — [What's new in SQL Server 2025](https://learn.microsoft.com/en-us/sql/sql-server/what-s-new-in-sql-server-2025)
- Reglas de terceros marcan como riesgo una retención de auditoría menor de 90 días. — [Datadog IaC rule](https://docs.datadoghq.com/security/code_security/iac_security/iac_rules/terraform/azure/small_msql_server_audit_retention/)

### Inferences
- Para evidencia de cumplimiento (decisiones humanas sobre hallazgos y exportaciones), un diseño coherente es: tablas ledger append-only, digests automáticos a blob inmutable, LTR con inmutabilidad y Auditing a blob inmutable. Así la evidencia resiste a un DBA y al borrado del servidor.
- Las exportaciones de evidencia que salen como archivos deben ir a Blob Storage con política de inmutabilidad (time-based o legal hold), no al sistema de archivos del contenedor.
- El período de retención legal lo define otro investigador (temas legales). Aquí solo constan los límites técnicos.
- Una alerta de Azure Policy o un "resource lock" (`CanNotDelete`) sobre el servidor lógico reduce el riesgo de perder las bases por borrado del servidor. No tengo fuente para esta recomendación concreta.

### Gaps
- No leí la página de backup immutability completa (modos time-based y legal hold, duración máxima).
- No leí la documentación de Azure Blob immutable storage (version-level WORM, bloqueo de política).

---

## 8. Logs, monitoreo e integridad de logs (SIEM)

### Takeaway
Azure SQL Auditing y Defender for SQL alimentan Log Analytics y Microsoft Sentinel. La integridad de los logs se obtiene con destinos separados del DBA, acceso mínimo al Storage y almacenamiento inmutable.

### Cited Findings
- El conector "Azure SQL Databases" de Sentinel envía datos a las tablas `SQLSecurityAuditEvents`, `SQLInsights`, `AutomaticTuning`, `QueryStoreWaitStatistics` y `Errors`. — [Sentinel: Azure SQL Databases connector](https://learn.microsoft.com/azure/sentinel/data-connectors/azure-sql-databases)
- Auditing hacia Log Analytics tiene costo por ingesta; se puede usar Storage como alternativa. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- El acceso al destino de auditoría es el control clave para separar al DBA del auditor. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- Defender for SQL detecta actividad anómala; las recomendaciones y alertas se ven en Microsoft Defender for Cloud. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)
- La autenticación con Entra queda en los audit logs de Azure SQL, no en los sign-in logs de Entra; hay que monitorear los cambios de pertenencia a grupos de Entra. — [Azure SQL security playbook](https://learn.microsoft.com/en-us/azure/azure-sql/database/security-best-practice)

### Inferences
- Eventos mínimos para el SIEM, desde la base: login fallido y exitoso, cambios de permisos y roles (`DATABASE_ROLE_MEMBER_CHANGE_GROUP`, `DATABASE_PERMISSION_CHANGE_GROUP`), DDL fuera de las migraciones, intentos de UPDATE o DELETE sobre tablas de auditoría, conexiones con TLS antiguo y alertas de Defender for SQL (inyección SQL, acceso desde ubicación inusual).
- Desde Valkey: fallos de autenticación (`ACL LOG`) y comandos denegados.
- Desde la aplicación: login, logout, acceso denegado, error de validación de token y cada decisión humana, con ID de correlación. Esto ya está en AGENTS.md 5.6; falta el destino central.
- Desde contenedores y plataforma: reinicios, cambios de imagen o revisión y cambios en Key Vault (logs de diagnóstico de Key Vault).

### Gaps
- No encontré una lista oficial de Microsoft de "action groups" recomendados para Azure SQL Auditing en esta sesión.
- No confirmé si Sentinel puede leer audit logs que van solo a Storage inmutable o si necesita además el destino Log Analytics.
- No investigué Azure Monitor para Container Apps ni App Service.
