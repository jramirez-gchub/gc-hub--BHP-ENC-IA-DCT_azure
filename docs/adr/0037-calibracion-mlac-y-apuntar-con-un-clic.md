# 0037. Calibración MLAC y apuntar la PTZ con un clic desde la Torre

Estado: Propuesta

## Contexto

`camera-lab` calibra la cámara panorámica con la PTZ con 1 botón (MLAC) y apunta la PTZ a un punto de la
panorámica. Hasta ahora, una persona tenía que abrir el banco en el equipo del punto. El operador de la Torre solo
podía mover la PTZ con flechas, zoom y presets. El contrato borde–nube no tenía cómo pedir ninguna de las 2 cosas.

## Decisión

1. El contrato pasa a la revisión 2.2. Solo agrega: un borde o una nube de la revisión 2.1 siguen válidos.
2. La acción `aim` del comando `ptz` lleva `x` e `y` (0 a 1) del cuadro panorámico. Usa el permiso
   `tower-cameras:ptz`, el mismo control exclusivo y la misma auditoría que el resto del control PTZ.
3. El comando `mlac` (`start`, `status`, `cancel`) maneja la calibración. Tarda minutos, por eso `start` responde de
   inmediato y la Torre consulta el estado cada 5 s.
4. MLAC usa el permiso nuevo `tower-cameras:calibrate`, solo del rol `admin`. La Torre lo rechaza (423) si otra
   persona tiene el control de la PTZ. El inicio y la cancelación quedan en la auditoría.
5. `hss-edge` llama a `POST /api/mapping/aim`, `/api/mlac/start` y `/api/mlac/cancel` del banco local. Los cuerpos
   salen solo de campos del comando verificado. La respuesta del banco se valida y se acota.
6. La calibración queda en el equipo del punto. La nube solo recibe el estado, la cantidad de puntos y un mensaje.

7. Antes de calibrar, el banco informa sus requisitos (`GET /api/mlac/requirements`): las 2 cámaras, el stream
   principal, el comparador por GPU, ninguna otra calibración o comparación y ninguna grabación. La Torre agrega que
   nadie más controle la PTZ. Con un requisito sin cumplir, el botón queda bloqueado, y la Torre y el borde rechazan
   `start`. Los 3 registran en el log los requisitos que fallan. Un banco sin esa ruta cuenta como no cumplido.
8. Mientras MLAC corre, la calibración tiene la PTZ: `hss-edge` responde `busy` a todo comando `ptz`, y la Torre no
   entrega el control (409).
9. La consulta de estado no puede frenar al borde. La nube une las consultas simultáneas de una cámara y guarda la
   última respuesta 4 s. `hss-edge` atiende comandos hasta 2 s por ciclo y deja el resto para el siguiente. Todas las
   peticiones de un comando `ptz` o `mlac` al banco comparten un plazo de 12 s, menor que los 15 s que espera la nube.

## Cambios de configuración

- Ningún puerto, secreto ni variable de entorno nuevo. La ACL del broker ya permite `cmd/+/req` y `cmd/+/res`.
- El equipo del punto necesita los módulos `calibracion_automatica` y `ptz_mapping` de `camera-lab`, con
  `/api/mlac/requirements`, y PyTorch con CUDA, kornia y LightGlue. El instalador del kit no instala los 3 últimos.
- Despliega la aplicación y actualiza `hss-edge` en el punto. Un borde anterior responde `unsupported`.

## Consecuencias

- Un borde simulado no calibra: responde `unsupported`. La Torre muestra el panel solo en un punto real.
- Sin 3 puntos de calibración, `aim` responde `not_found` y la Torre pide ejecutar MLAC.
- El clic solo existe en la primera panorámica del punto, con el control de la PTZ.
- MLAC mueve la PTZ durante varios minutos. En ese tiempo la PTZ no vigila.
