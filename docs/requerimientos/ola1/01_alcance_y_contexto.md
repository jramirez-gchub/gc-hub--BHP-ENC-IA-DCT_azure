# 01. Alcance y contexto de la Ola 1

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

## 1. Objetivo

BHP necesita datos objetivos del terreno para controlar HSS en Early Works del proyecto ENC.
La Ola 1 instala puntos de monitoreo con cámaras e IA.
La IA detecta incumplimientos de EPP y conductas inseguras.
El sistema publica los hallazgos críticos en la Torre de Control en 0 a 2 minutos (SoW p.3, §5.2; KOM L.6).

La Ola 1 es un piloto. BHP usa los resultados para decidir si continúa o amplía el servicio en la etapa EXE (SoW p.9, §7.3).

## 2. Flujo de la solución

1. **Captura**: cámaras PTZ en el punto de monitoreo.
2. **Detección**: analítica IA en el borde. Detecta EPP y conductas inseguras.
3. **Publicación**: el hallazgo crítico llega a la plataforma en 0 a 2 minutos.
4. **Acción**: la Torre de Control y los equipos HSS de BHP revisan y deciden.

Fuente: KOM L.6.

## 3. Requerimientos de alcance

| ID | Requerimiento | Origen | Fuente | Estado |
|---|---|---|---|---|
| ALC-01 | La Ola 1 se ejecuta bajo la autorización LNTP 1, de enero a septiembre de 2027. | SoW | p.10, §7.5 | Definido |
| ALC-02 | El alcance firme es 1 punto de monitoreo. Este punto se prueba off-site en H0 y luego se instala en terreno al inicio de LNTP 1. Es el mismo punto en dos momentos. | SoW | p.10, §7.4; p.35, §9.13 | Definido |
| ALC-03 | BHP puede activar hasta 9 puntos adicionales. El tope total es 10 puntos en terreno. | SoW | p.10, §7.4; p.14, §7.5.2 | Definido |
| ALC-04 | Cada punto adicional es una orden con Go/No-Go de BHP. El gatillo combina desempeño de la solución, apertura del frente ENC y requerimiento formal de BHP. | SoW | p.14, §7.5.2 | Definido |
| ALC-05 | Cada punto activado cumple las mismas actividades y entregables que el punto firme. | SoW | p.14, §7.5.2 | Definido |
| ALC-06 | Los puntos se instalan en Faena Escondida y sectores aledaños. Solo monitorean espacios exteriores. | SoW | p.35, §9.13 | Definido |
| ALC-07 | GC-HUB propone la ubicación de cada punto según el programa ENC y los frentes de mayor actividad. BHP aprueba la ubicación. | SoW | p.13, §7.5.1; p.35 | Definido |
| ALC-08 | La solución integra los resultados de la Ola 1 en la Plataforma de Visualización Centralizada – Torre de Control. | SoW | p.5, §6.2.3; p.22, §7.5.5 | Definido |
| ALC-09 | La solución sigue el principio pilot-first. La solución es simple, modular, flexible y escalable. No sobrediseñe. | SoW | p.3, §5.1; p.4, §6.1 | Definido |
| ALC-10 | La solución queda preparada para una integración futura con el paquete Gestión Inteligente. Esta integración no es parte del alcance. | SoW | p.3, §5.1; p.5, §6.2.3 | Definido |
| ALC-11 | Si BHP no continúa la Ola 1, GC-HUB retira solo sus activos propios. GC-HUB mantiene la solución disponible hasta que BHP confirme el cierre o la transferencia. | SoW | p.15, §7.5.2; p.32, §9.9 | Definido |

## 4. Fuera de alcance

| ID | Exclusión | Fuente |
|---|---|---|
| ALC-20 | GC-HUB no ejecuta obras: fundaciones, preparación de suelos, instalación física, SAT, comisionamiento, reubicación ni retiro de los puntos. El contratista de construcción ejecuta estas tareas. | SoW p.6, §6.4.2 |
| ALC-21 | GC-HUB no supervisa cuadrillas, contratistas ni equipos móviles. Excepción: la supervisión técnica de los trabajos en los puntos de monitoreo. | SoW p.6, §6.4.2 |
| ALC-22 | La solución no identifica personas por nombre. La solución no se usa con fines disciplinarios. | SoW p.7, §6.4.2 |
| ALC-23 | GC-HUB no toma decisiones HSS, contractuales ni legales por BHP. | SoW p.6, §6.4.1 |
| ALC-24 | No se monitorean oficinas, salas, comedores, campamentos ni otros recintos interiores. | SoW p.35, §9.13 |
| ALC-25 | No se requiere vigilancia humana continua 24x7. GC-HUB puede ofrecerla como capacidad adicional con costo aparte. | SoW p.5, §6.2.1; p.36 |
| ALC-26 | La instalación física de un videowall en Santiago está fuera de alcance. | SoW p.37, §9.13 |
| ALC-27 | No se implementan infraestructura, cloud, modelos de IA ni integraciones que BHP no autoriza. | SoW p.7, §6.4.2 |
| ALC-28 | Las funciones del paquete Gestión Inteligente están fuera de alcance. | SoW p.6, §6.4.1 |
| ALC-29 | Los datos GPS de camiones (sistema Dispatch) son de la Ola 2. No son parte de la Ola 1. | SoW p.5, §6.2.2 |
| ALC-30 | El Módulo de Polvo es un alcance adicional opcional (Adenda N°01). No modifica el alcance base. | KOM L.30 |

## 5. Actores

| Actor | Rol en la Ola 1 | Fuente |
|---|---|---|
| BHP (Owner) | Define prioridades, ubicaciones y criterios de éxito. Aprueba. Es dueño de los datos y de los equipos de la Ola 1. Evalúa el desempeño. | SoW p.24, §8.2 |
| EPCM | Coordina frentes, ventanas y restricciones de terreno. Acuerda la selección del software. Dispone del contratista de construcción. | SoW p.24, §8.2; p.40 |
| Contratista de construcción | Aporta la mano de obra. Ejecuta fundaciones, instalación, SAT, comisionamiento, reubicación, retiro y señalética. | SoW p.24, §8.2 |
| GC-HUB | Diseña, provee, configura, calibra, opera, mantiene y da soporte. Escribe los procedimientos y supervisa al contratista. | SoW p.24–25, §8.2 |
| BHP Technology | Valida arquitectura, integraciones, ciberseguridad y datos. | SoW p.25, §8.2 |
| HSS / RRLL / Data Privacy | Validan criterios de monitoreo, uso no disciplinario, anonimización y privacidad. | SoW p.25, §8.2 |
| Project Controls / Contracts | Usan la información. No delegan decisiones en GC-HUB. | SoW p.25, §8.2 |

## 6. Glosario

| Término | Significado |
|---|---|
| Ola 1 | Módulo del servicio para el monitoreo de condiciones HSS. |
| H0 | Etapa de prediseño y pruebas off-site (oct–dic 2026). |
| LNTP 1 | Autorización de BHP para ejecutar la Ola 1 (ene–sep 2027). |
| Punto de monitoreo | Estructura con cámaras, cómputo de borde, energía y enlace. |
| Punto firme | El primer punto. Es parte del alcance base. |
| Hallazgo | Evento HSS que detecta la IA. Puede ser crítico o no crítico. |
| Hallazgo crítico | Hallazgo de la lista que BHP y GC-HUB acuerdan en H0. Se publica en 0 a 2 minutos. |
| Torre de Control | Plataforma de Visualización Centralizada. Consolida las tres Olas. |
| Cuadrícula cloud | Vista en la nube de varias cámaras al mismo tiempo. |
| Polígono / geocerca | Zona que el usuario dibuja en la imagen o en el mapa para activar reglas. |
| EPP | Equipo de protección personal. |
| FWP | Functional Work Plan (plan funcional de trabajo). |
| FAT / SAT / UAT | Pruebas de fábrica / en sitio / de usuario. |
| PIE | Plan de Inspección y Ensayos. |
| Go/No-Go | Decisión de BHP de seguir o no. |
| EXE | Etapa posterior de escalamiento (desde sep-2027). Necesita otro SoW. |
