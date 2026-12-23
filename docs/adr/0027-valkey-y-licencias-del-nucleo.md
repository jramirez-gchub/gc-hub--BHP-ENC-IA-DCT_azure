# 0027. Valkey como almacén de sesiones y licencia propietaria del núcleo GC-HUB

- Estado: Aceptada
- Fecha: 2026-11-30
- Relacionado: [0002](0002-autenticacion-bff-oidc.md) y [0008](0008-rate-limiting-propio.md) (usos de Valkey), [0025](0025-sql-server-con-kysely-y-almacen-de-lectura.md) (base de datos).

## Contexto

El proyecto debe definir la arquitectura y la selección de software del núcleo GC-HUB con claridad de copyright y de costos de licencia (ARQ-09, ARQ-15, SEG-07). Dos temas estaban abiertos:

1. Redis o Valkey. Los ADR 0002 y 0008 usan Valkey para sesiones, el estado del login OIDC y el límite de tasa, pero ningún ADR decidió entre Redis y Valkey por su licencia.
2. El repositorio no tenía archivo `LICENSE` ni aviso de copyright. Los paquetes son `"private": true`, sin campo `license`.

Licencias vigentes (consultadas el 2026-11-30):

| Opción | Licencia | Costo de licencia | Obligaciones |
| --- | --- | --- | --- |
| Valkey 9 | BSD-3-Clause (OSI). Proyecto de la Linux Foundation, fork de Redis 7.2.4 | Ninguno | Conservar el aviso de copyright |
| Redis 8 instalado por nosotros | RSALv2, SSPLv1 o AGPLv3, a elección. Solo AGPLv3 es de código abierto | Ninguno | AGPLv3: publicar el código si se modifica Redis y se ofrece por red. RSALv2 y SSPLv1 no son de código abierto |
| Azure Managed Redis | Comercial (Redis Enterprise), incluida en el servicio | Pago por uso | Dependencia de un servicio propietario. Reemplaza a Azure Cache for Redis, que Microsoft retira |

La aplicación usa solo comandos básicos (`get`, `set`, `incr`, `expire`, `getdel`, `multi`) con el cliente `ioredis` (MIT).

## Decisión

1. La aplicación usa **Valkey** en todos los entornos. En desarrollo, `valkey/valkey:9.1.3-alpine` (Compose). En producción, Valkey en AKS.
2. No se instala Redis 8. No se usa Azure Managed Redis salvo que BHP exija un servicio administrado. En ese caso se registra en un ADR nuevo, con su costo.
3. El cliente sigue siendo `ioredis`. Valkey es compatible con su protocolo.
4. El núcleo GC-HUB tiene licencia **propietaria de GC-HUB SpA**:
   - El archivo `LICENSE` de la raíz declara el copyright y las condiciones.
   - Cada `package.json` del repositorio declara `"license": "UNLICENSED"`: npm no ofrece una licencia de uso.
   - Los componentes de terceros conservan su licencia. Los datos, configuraciones y modelos ajustados que el contrato declara de BHP (ARQ-03, DAT-09, IA-12) no son parte del núcleo.
5. Una dependencia nueva con licencia copyleft (GPL, AGPL, SSPL) o no abierta (RSAL, BUSL) necesita un ADR antes de entrar al núcleo.

## Consecuencias

- Sin costo de licencia para el almacén de sesiones. El costo es solo de los nodos de AKS.
- Valkey en AKS necesita operación propia: persistencia, contraseña desde el gestor de secretos y respaldo. Las sesiones se pueden perder sin daño de datos: el usuario inicia sesión otra vez.
- Compartir el contrato `@gchub/edge-contract` con un tercero (por ejemplo, el fabricante del borde) necesita una autorización escrita de GC-HUB SpA, según el `LICENSE`.
- El relé de medios de producción usa la imagen de MediaMTX sin ffmpeg: la imagen `-ffmpeg` trae libx264 (GPL) y el relé no recodifica.

## Pendiente

- Revisión legal del texto de `LICENSE` por quien lleva el contrato con BHP.
- Licencia de uso que GC-HUB entrega a BHP sobre el núcleo durante el servicio y al cierre (ALC-11).
- Validación de Azure como nube por BHP (ARQ-05, TBD-12).

## Fuentes

- Licencias de Redis: <https://redis.io/legal/licenses/>
- Valkey, Linux Foundation: <https://www.linuxfoundation.org/press/linux-foundation-launches-open-source-valkey-community>
- Retiro de Azure Cache for Redis: <https://learn.microsoft.com/azure/azure-cache-for-redis/retirement-faq>
- Licencias de las dependencias: campo `license` de cada `package.json` instalado.
