# 03. Punto de monitoreo (hardware)

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Este archivo cubre el hardware de cada punto: cámaras, estructura, cómputo, energía y enlace.
Prefijo: **HW**.

---

## 1. Cámaras

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-01 | Cada punto tiene 4 cámaras en total. | SoW | p.35, §9.13 | Definido |
| HW-02 | 3 cámaras son PTZ con analítica IA. Las 3 cámaras aseguran la cobertura, la orientación y el campo visual. | SoW | p.35, §9.13 | Definido |
| HW-03 | 1 cámara superior está en la parte alta de la estructura. Tiene control remoto, movimiento PTZ y zoom óptico. Sirve para inspección visual bajo demanda. | SoW | p.13, §7.5.1; p.35 | Diferencia (DIF-01) |
| HW-04 | Las cámaras usan protocolos abiertos: ONVIF y RTSP. | SoW | p.28, §9.2; p.36 | Definido |
| HW-05 | GC-HUB puede proponer cámaras y VMS propios. BHP aprueba. | SoW | p.29, §9.2.1 | Definido |
| HW-06 | La ingeniería define la disposición física de las cámaras: altura, orientación, línea de vista, campo visual y cobertura. | SoW | p.13, §7.5.1 | Definido |

## 2. Estructura y ubicación

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-10 | La estructura puede ser carro autónomo, poste fijo, poste móvil, monoposte, mástil u otra opción justificada. | SoW | p.35, §9.13 | Definido |
| HW-11 | Si la estructura es un monoposte, el mástil tiene 6 m de altura. | SoW | p.35, §9.13 | Definido |
| HW-12 | GC-HUB propone un carro autónomo. El carro no necesita obra civil permanente. Es desmontable y reubicable. | KOM | L.6; L.24 | Por definir (TBD-08) |
| HW-13 | El punto es reubicable. El punto sigue el avance del frente sin rehacer la configuración. | SoW+KOM | p.35, §9.13; KOM L.25 | Definido |
| HW-14 | El diseño usa un área de referencia de 100 x 100 m por zona piloto. | SoW | p.35, §9.13 | Por definir (TBD-06) |
| HW-15 | La ingeniería define estructuras de soporte, bases, anclajes y requerimientos de fundaciones y suelos. El contratista ejecuta las fundaciones. | SoW | p.13, §7.5.1 | Definido |
| HW-16 | La ingeniería incluye acceso seguro para mantenimiento. | SoW | p.13, §7.5.1 | Definido |

## 3. Cómputo de borde

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-20 | Cada punto tiene cómputo de borde para la inferencia IA, con unidades de respaldo. | SoW+KOM | p.41, §12.2.3; KOM L.24 | Definido |
| HW-21 | El gabinete de borde contiene inferencia, almacenamiento local y comunicaciones en un solo envolvente. | KOM | L.24 | Definido |
| HW-22 | El borde ejecuta inferencia, anonimización, buffer local, reglas y geocercas. | KOM | L.26 | Definido |
| HW-23 | El cómputo de borde tiene capacidad para procesar las 3 cámaras IA y cumplir la latencia de PUB-01. | KOM | L.27 | Por definir (TBD-11) |

## 4. Energía

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-30 | GC-HUB provee la energía del punto: paneles solares, baterías, UPS u otra fuente. El punto no depende de la red de faena. | SoW | p.31, §9.6; p.41, §12.2.5 | Definido |
| HW-31 | GC-HUB declara la autonomía esperada, el respaldo, las limitaciones y las condiciones mínimas de operación. | SoW | p.35, §9.13 | Por definir (TBD-05) |
| HW-32 | La ingeniería eléctrica define autonomía, paneles, baterías, respaldo, distribución, puesta a tierra y protecciones. | SoW | p.13, §7.5.1 | Definido |
| HW-33 | Propuesta: bus DC de 48 V, 3 paneles FV, controlador MPPT, banco LiFePO4 48 V / 110 Ah (≈ 5,3 kWh). Consumo estimado 149 W (3,58 kWh/día). | KOM | L.27 | Por definir (TBD-05) |
| HW-34 | La autonomía sin sol cubre la ventana de mantenimiento. | KOM | L.27 | Por definir (TBD-05) |

## 5. Enlace y red

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-40 | GC-HUB provee, opera y mantiene la conectividad del punto. BHP no garantiza cobertura. | SoW | p.31, §9.6; p.36, §9.13; p.40 | Definido |
| HW-41 | El punto resuelve su conectividad con sus propios componentes. No usa repetidores ni antenas fuera del punto. | SoW | p.40–41, §12.2.2 | Definido |
| HW-42 | GC-HUB define ancho de banda, latencia, disponibilidad y respaldo del enlace. | SoW | p.12, §7.5.1; p.31, §9.6 | Por definir (TBD-09) |
| HW-43 | Propuesta: enlace satelital (Starlink) como principal, respaldo celular (5G) donde exista cobertura, túnel cifrado y failover automático. | KOM | L.26; L.27 | Diferencia (DIF-05) |
| HW-44 | La red del punto está separada de la red de operación de la faena. | SoW+KOM | p.28, §9.2; KOM L.28 | Definido |
| HW-45 | Los dispositivos tienen configuración segura de base: sistema operativo, cámaras, gateways y conectores. | SoW | p.28, §9.2 | Definido |

## 6. Ambiente y operación exterior

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-50 | El punto resiste las condiciones de faena: grado IP, polvo, vibración, temperatura, viento y operación día/noche. | SoW | p.13, §7.5.1 | Definido |
| HW-51 | El diseño considera un entorno greenfield, terreno irregular, frentes dinámicos y operación potencialmente 24/7. | SoW | p.34–35, §9.13 | Definido |
| HW-52 | La solución no genera riesgos nuevos para trabajadores, tránsito o equipos móviles. | SoW | p.33, §9.10 | Definido |

## 7. Señalética, propiedad y repuestos

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-60 | GC-HUB provee la señalética informativa de captura de imágenes, según la ley. El contratista la instala. Sin señalética, el punto no puede operar. | SoW | p.15, §7.5.2 | Definido |
| HW-61 | Los equipos de la Ola 1 quedan en propiedad de BHP. | SoW | p.11, §7.5.1; p.32, §9.9; p.41 | Definido |
| HW-62 | GC-HUB mantiene un stock de repuestos y consumibles. El tiempo de reposición cumple los niveles de servicio. | SoW | p.41, §12.2.6 | Definido |
| HW-63 | GC-HUB provee los equipos, materiales de montaje y herramientas. El contratista aporta la mano de obra. | SoW | p.24, §8.2; p.40, §12.2 | Definido |
| HW-64 | Los equipos pasan una prueba de fábrica (FAT) antes del despacho a faena. | SoW | p.12, §7.5.1 | Definido |

## 8. Activación de puntos adicionales

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| HW-70 | El diseño permite replicar el punto hasta 10 puntos sin rediseño. | SoW | p.31, §9.7 | Definido |
| HW-71 | GC-HUB entrega un flujo documentado para activar nuevos puntos. | SoW | p.13, §7.5.1; KOM L.21 | Definido |
| HW-72 | Plazo de entrega propuesto: 2 semanas desde la orden con aviso previo firme; 6 semanas sin aviso firme. | KOM | L.7 | Diferencia (DIF-06) |
| HW-73 | Cada punto activado tiene un precio unitario. Cada reubicación se valoriza como evento. | KOM | L.7 | Diferencia (DIF-07) |
