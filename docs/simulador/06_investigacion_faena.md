# 06. Investigación de frentes de trabajo para el mundo 3D

> Confidencial. Uso interno bajo el NDA con GC-HUB SpA.

Fecha de la investigación: 2026-11-12.

Este archivo reúne datos de equipos, personas y terreno de la minería a cielo abierto del norte de Chile. El objetivo es que el mundo 3D (`04_mundo_3d.md`) se parezca más a un frente real. El archivo no cambia código.

Marcas de cada dato:

- **[V]**: leído en la página durante esta sesión. Lleva la URL.
- **[R]**: visto solo en el extracto de un buscador.
- **[M]**: de memoria del autor. Verifica antes de usarlo como cifra de diseño.

PRECAUCIÓN: los números de equipos cambian con el modelo, el cuerpo y los neumáticos. Los rangos indican esas diferencias. Toda cifra es aproximada.

## 1. Resumen

1. **El camión de gran tamaño es mucho mayor que el del simulador.** Un CAT 793F mide 13,4 m de largo y 8,6 m de ancho sobre la cabina [V]. El camión actual mide 9 m × 5,2 m.
2. **Hay dos clases de camión en un proyecto de construcción.** El camión rígido de 230 t (793F) y el articulado de 36 a 41 t (CAT 740 y 745). El articulado mide cerca de 11 m × 3,4 m [V, R].
3. **La berma tiene una regla legal de altura.** En un botadero, el cordón mide al menos 1/2 rueda del camión mayor. En un camino con precipicio, el pretil mide al menos 2/3 de la rueda [V]. Con un 793F la rueda mide cerca de 3,6 m [M]. La berma de 1,6 m del escenario actual solo sirve para camiones de rueda menor a 3,2 m.
4. **La velocidad máxima en caminos de tierra es 50 km/h.** Una señal puede fijar un valor menor [V].
5. **Un vehículo menor lleva pértiga de 3 m o más, o baliza.** Así lo exige el reglamento cerca de equipos de gran tonelaje [V]. Una camioneta sin pértiga es un hallazgo natural.
6. **Toda persona a pie en un área de equipos usa distintivos reflectantes de alta visibilidad.** Los coleros de botadero llevan chaleco reflectante e iluminación propia [V].
7. **El camino de acarreo cabe al menos 2 camiones mayores en cruce.** Si no cabe, el reglamento pide zonas de cruce señalizadas [V]. Valores de diseño frecuentes: 3 a 3,5 veces el ancho del camión [M].
8. **El terreno real es ocre, gris y rojizo, sin vegetación.** El fondo es una cordillera de laderas largas y un volcán de cima clara. Plano, no cajas verticales [M].
9. **El polvo y la luz definen la imagen.** Cielo muy limpio, sombras duras y contraluz fuerte al atardecer. Las torres de iluminación son la fuente principal de noche [M].
10. **El presupuesto de caras permite agregar mucho.** El prototipo usa 4.830 caras en 4,1 ms de dibujo. Un camión grande de 40 cajas agrega cerca de 240 caras.

## 2. Cómo es un frente de trabajo

### 2.1 Tipos de frente

| Frente | Qué ocurre | Quién trabaja ahí | Fuente |
| --- | --- | --- | --- |
| Frente de carguío | Una excavadora o una pala carga camiones. El camión entra en reversa y se ubica a un costado. | 1 operador por máquina. 1 a 2 personas a pie fuera del radio de giro (supervisor, señalero). | [M] |
| Plataforma de movimiento de tierra | Un tractor, una motoniveladora y un rodillo forman una plataforma. Camiones descargan y esparcen. | 3 a 6 operadores. 1 topógrafo con ayudante. 1 señalero. | [R] ACHS, [M] |
| Camino de acarreo | Camiones circulan a velocidad. Un aljibe riega. Una motoniveladora perfila. | Solo operadores. Personas a pie solo en cruces o con bloqueo. | [V] DS 132 |
| Botadero y acopio | El camión descarga en el borde. Un tractor empuja el material. | 1 colero (señalero de descarga) con chaleco e iluminación propia. | [V] DS 132 |
| Instalación de faena y estacionamiento | Oficinas, contenedores, baños, bus, camionetas. Hay mucha gente a pie. | Cuadrillas, supervisores, prevencionista, conductores. | [M] |

### 2.2 Disposición y distancias

| Elemento | Valor típico | Fuente |
| --- | --- | --- |
| Radio de giro de la excavadora grande | 6 a 8 m desde el eje de giro (cola 19 ft 7 in = 6,0 m en la PC2000-11) | [R] |
| Distancia de exclusión usual alrededor de una máquina en operación | 1,5 veces el radio de giro, al menos 10 m. Cada faena fija su valor. | [M] |
| Distancia peatón–vehículo en movimiento del simulador | 12 m | `04_mundo_3d.md` |
| Salida de emergencia en camino de fuerte pendiente | Cada 200 m | [V] DS 132 art. 351 |
| Camino de acarreo | 2 carriles. Ancho de 3 a 3,5 veces el ancho del camión mayor. | [M], [V] DS 132 art. 350 |
| Zona de estacionamiento de camionetas | Separada del camino de acarreo. Fila con topes. | [M] |

### 2.3 Quién va a pie y dónde

- El operador va en la cabina. No se baja en el frente sin permiso.
- El señalero y el colero van fuera del giro, con vista del operador. Usan chaleco reflectante.
- El topógrafo va con trípode y jalón. Trabaja en la plataforma, fuera del tránsito de equipos.
- El supervisor y el prevencionista caminan entre el estacionamiento y el frente.
- Los mecánicos trabajan junto a un equipo detenido, con bloqueo.
- Un grupo en charla de 5 minutos se ubica en una zona libre, lejos del camino.

### 2.4 Qué se prohíbe cerca de equipos (base de las reglas de cámara)

| Regla | Origen |
| --- | --- |
| Persona sin distintivos reflectantes de alta visibilidad en un área de equipos de carguío o transporte | [V] DS 132, art. 121 |
| Vehículo menor sin pértiga (3 m o más) ni baliza cerca de equipos de gran tonelaje | [V] DS 132, art. 247 |
| Persona dentro del radio de giro de una excavadora en operación | [M] práctica común |
| Persona entre el camión y la berma del botadero | [M] práctica común |
| Persona a pie en el camino de acarreo fuera de un cruce señalizado | [M] práctica común |
| Uso de celular en el cruce de la vía de acarreo | Requerimientos Torre de Control HSS |
| Persona sin casco | Requerimientos Torre de Control HSS |

## 3. Equipos y vehículos

Convención: dimensiones en m, largo × ancho × alto. Las cifras [V] vienen de fichas de fabricante o de listados de revendedores que copian la ficha.

### 3.1 Camiones

| Equipo | Largo × ancho × alto | Colores | Forma para cajas | Velocidad | Fuente |
| --- | --- | --- | --- | --- | --- |
| Camión rígido grande, CAT 793F (carga 227 a 231 t) | 13,4 × 8,6 (sobre visera) × 5,7 (techo cabina). Con tolva alzada: 13,7. Ancho de ruedas 7,6. Distancia entre ejes 5,9. | Amarillo CAT con tolva amarilla, o color de la flota. Neumáticos negros. | Chasis bajo. Tolva ancha, con visera que cubre la cabina. Cabina a la izquierda y adelante. Escalera lateral. | 60 km/h cargado como máximo. En faena 20 a 40 km/h. | [V] codeready.org (ficha CAT) |
| Camión rígido mediano, CAT 785 (136 t) | 11,0 × 6,6 × 5,8 | Igual al anterior | Igual, más pequeño | 56 km/h máximo | [V] codeready.org |
| Camión articulado, CAT 740 (36 a 38 t) | 10,9 × 3,43 × 3,75 si la cifra es en pies (35,73 × 11,26 × 12,29 ft) | Amarillo CAT, tolva amarilla o gris | Chasis articulado con 3 ejes. Cabina corta. Tolva con borde alto. | 55 km/h máximo (34 mph) | [V] ritchiespecs.com. Unidad dudosa. |
| Camión articulado, CAT 745 (41 t) | Tolva 6,46 de largo. Ancho sobre guardabarros 3,37. Altura de carga 3,18. Tolva alzada 7,3. | Igual | Igual | Igual | [R] ficha de dealer |

Notas de camiones:

- El aljibe grande es un 777 con tanque de hasta 75.700 L (20.000 gal). Pesa 147 t lleno [R] cat.com y dealers. No encontré largo ni ancho. Estimo 10 × 6 × 5 m [M].
- Rueda de un 793F: neumático 40.00R57 [V]. Diámetro cerca de 3,6 m [M].
- Rueda de un articulado 740: neumático 29.5R25 [R]. Diámetro cerca de 1,7 m [M].
- Punto ciego: el camión rígido grande no ve una camioneta a menos de 10 a 15 m delante de la defensa. Es dato de práctica [M]. ISO 5006 define una prueba con círculo de 12 m [R].
- Seguridad: el camión rígido lleva baliza naranja o ámbar, luces de trabajo y alarma de retroceso [M].

### 3.2 Máquinas de carguío y movimiento de tierra

| Equipo | Largo × ancho × alto | Colores | Forma para cajas | Velocidad | Fuente |
| --- | --- | --- | --- | --- | --- |
| Excavadora hidráulica grande, Komatsu PC2000-11 (202 a 207 t, balde 12 a 13,7 m³) | Largo 17,0 (55 ft 10 in). Alto de cabina cerca de 7 [R]. Ancho de orugas y cuerpo 6,5 a 7,5 [M]. Pluma 8,7. Brazo 3,9. Balde ancho 2,6 a 2,7 (102 a 107 in). | Komatsu: azul oscuro y blanco, o amarillo en flotas Cat. Naranja o amarillo según contratista. | Orugas largas. Torre con contrapeso. Cabina elevada a un costado. Pluma, brazo y balde. | 2 a 3 km/h | [V] komatsu.com (peso, balde, pluma, brazo). [R] largo y cabina. |
| Cargador frontal grande, CAT 994K (240 t, balde 19 a 24 m³) | Largo 19 a 20. Ancho sobre neumáticos 5,7. Alto con balde alzado 11,8 o 12,6. Alto de cabina 7,1. | Amarillo CAT | Chasis articulado. Cabina alta. Brazos largos. Balde muy ancho. | 15 a 20 km/h [M] | [V] ritchiespecs.com. Unidad dudosa (pies). [R] cabina 7.119 mm. |
| Tractor de orugas grande, CAT D10T2 (70,2 t) | Cuerpo 5,3. Con hoja SU y desgarrador cerca de 9,2. Ancho sobre muñones 3,74. Alto de cabina 4,1. | Amarillo CAT | Orugas cortas. Hoja frontal. Desgarrador trasero (1 a 3 dientes). | 10 a 12 km/h [M] | [R] dealers. Hoja: sin dato. |
| Motoniveladora, CAT 16M3 (32,4 t) | Largo 10,6 a 12 (417 a 474 in). Ancho 3,41 (134 in). Alto de cabina 3,7 (12,2 ft). Hoja 4,9 (16 ft). | Amarillo CAT | Chasis largo. Cabina atrás. Hoja bajo el chasis, entre ejes. Desgarrador atrás. | 51 km/h máximo (32 mph). En trabajo 5 a 15 km/h. | [V] ritchiespecs.com |
| Rodillo compactador vibratorio de 10 a 20 t | 6 a 7 × 2,3 a 2,5 × 3 | Amarillo o naranja | Tambor frontal ancho. Cabina elevada. Dos módulos. | 8 a 12 km/h | [M] |
| Perforadora rotatoria de pozos de tronadura, Pit Viper 271 | Mástil abajo: 25,5 de largo, 6,8 alto. Mástil arriba: 12,6 de largo, 26,5 de alto. Ancho 5,6 a 5,9. Peso 84 t. | Naranja y gris (Epiroc) | Chasis sobre orugas, mástil muy alto. | 1 a 2 km/h al desplazarse | [R] Epiroc y Atlas Copco. Cifras de fuentes difieren: 25,5 a 26,8 m (mástil abajo). |

### 3.3 Vehículos de apoyo

| Equipo | Largo × ancho × alto | Colores | Forma para cajas | Velocidad en faena | Fuente |
| --- | --- | --- | --- | --- | --- |
| Camioneta 4×4 con pértiga y baliza | 5,3 × 1,9 × 1,8, más pértiga hasta 3 m o más del suelo | Blanca, con franjas reflectantes. Pértiga con bandera naranja o roja. Baliza ámbar. | Cabina y caja. Mástil delgado con bandera. | 30 a 40 km/h | [M]. Pértiga: [V] DS 132 art. 247 |
| Bus de personal | 12 × 2,5 × 3,3 (grande). Minibús 6 × 2 × 2,6. | Blanco con franja. Algunos amarillos. | Caja larga con ventanas. | 30 a 50 km/h | [M] |
| Camión combustible y lubricantes | 9 × 2,5 × 3,5 | Blanco o rojo, con estanque cilíndrico | Chasis con estanque horizontal. Mangueras. | 20 a 40 km/h | [M] |
| Torre de iluminación móvil | Transporte 2,1 × 1,3 × 2,1. Mástil 7 a 8,5 m. | Amarillo, naranja o blanco | Remolque bajo. Mástil telescópico. 4 lámparas LED de 320 W en el extremo. | 0 | [R] Atlas Copco, Generac |
| Contenedor oficina o refugio | 6,1 × 2,44 × 2,6 | Blanco, gris, azul o verde | Caja con puerta y ventana | 0 | [M] |
| Baño químico portátil | 1,2 × 1,2 × 2,3 | Azul, verde o blanco | Caja vertical | 0 | [M] |
| Generador diésel en contenedor o en patín | 3 × 1,2 × 1,8 | Blanco o gris | Caja baja con escape | 0 | [M] |

### 3.4 Señales y barreras

| Elemento | Valor | Fuente |
| --- | --- | --- |
| Cono de tránsito | 0,45 a 0,70 m de alto. Naranja con banda blanca reflectante. | [M] |
| Delineador o poste con cadena | 1,0 a 1,2 m. Rojo y blanco o amarillo y negro. | [M] |
| Señal de velocidad o de exclusión | Panel de 0,6 a 1,2 m sobre poste de 2 m | [M] |
| Barrera tipo New Jersey de hormigón | 0,8 × 0,6 × 3,0 m (módulo). Gris o blanca. | [M] |
| Cordón de borde de botadero | Altura mínima 1/2 rueda del camión mayor. Pendiente del botadero hacia el borde al menos 1 %. | [V] DS 132, art. 342 |
| Pretil de camino con precipicio o curva | Altura mínima 2/3 de la rueda del equipo | [V] DS 132, art. 351 |
| Tope de rueda (calzo) | Cuña de 0,3 × 0,3 × 0,3 m para vehículo pequeño. Para camión grande, bloque de roca o hormigón de 1 m. | [M] |

Alturas de berma que resultan (con rueda de 3,6 m del 793F [M] y de 1,7 m del articulado [M]):

| Caso | Camión 793F | Camión articulado |
| --- | --- | --- |
| Botadero, 1/2 rueda | 1,8 m | 0,85 m |
| Camino con precipicio, 2/3 rueda | 2,4 m | 1,1 m |

PRECAUCIÓN: el número de artículo viene del texto "modificado por Decreto 34" de SONAMI. El texto vigente puede tener otra numeración. Hay una consulta pública de modificación del DS 132 desde junio de 2025 [R]. Confirma el texto consolidado en LeyChile.

## 4. Personas

### 4.1 Cuadrillas por tipo de frente

| Frente | Operadores | A pie | Total típico | Fuente |
| --- | --- | --- | --- | --- |
| Frente de carguío (1 excavadora, 3 a 4 camiones) | 4 a 5 | 1 a 3 (supervisor, señalero, prevencionista) | 5 a 8 | [M] |
| Plataforma de movimiento de tierra | 5 a 8 (excavadora, tractor, motoniveladora, rodillo, camiones, aljibe) | 3 a 5 (topógrafo, ayudante, señalero, capataz) | 8 a 13 | [R] aviso laboral, [M] |
| Camino de acarreo | 3 a 6 | 0 a 2 | 3 a 8 | [M] |
| Botadero o acopio | 1 a 2 (tractor) y camiones | 1 colero | 2 a 4 | [V] DS 132 art. 343 |
| Instalación de faena | 0 a 2 | 10 a 30 en turno de cambio | 10 a 30 | [M] |

Una cuadrilla de topografía tiene un topógrafo o geomensor calificado, ayudantes (alarifes) y transporte. Uno de ellos conoce primeros auxilios [R] ACHS.

### 4.2 Elementos de protección personal (EPP)

| Elemento | Uso en minería chilena | Color usual | Fuente |
| --- | --- | --- | --- |
| Casco | Clase A tipo II según NCh 461 | Blanco: supervisores y visitas. Amarillo: operarios. Azul: técnicos o mecánicos. Verde: prevención. Naranja: señaleros o contratistas. | NCh 461 [R]. Colores por cargo: [M]. |
| Chaleco o ropa de alta visibilidad | Obligatorio donde circulan equipos | Verde limón o naranja, con bandas reflectantes plateadas | [V] DS 132 art. 121. Colores: [M] |
| Lentes de seguridad | Siempre en faena | Transparentes. Oscuros de día en altura. | [R] |
| Zapatos de seguridad | Con puntera | Marrón o negro | [R] |
| Protección auditiva | Cerca de equipos y perforación | Tapones o fonos amarillos o naranjos | [R] |
| Mascarilla o respirador | Polvo y sílice | Blanca o gris | [R] SONAMI |
| Arnés | Trabajo en altura (más de 1,8 m) | Rojo, naranja o verde con eslinga | [M] |
| Ropa de trabajo | Camisa y pantalón con reflectante | Azul marino, gris o naranja | [M] |

ADVERTENCIA: el color del casco por cargo no sigue una norma única. Cada empresa define su código. No uses el color como dato de verdad-terreno. El simulador solo debe tener "casco sí o no".

La sección 3 del prototipo usa chaleco verde limón o naranja y casco blanco o amarillo. Esos colores son coherentes con la práctica descrita.

### 4.3 Comportamientos que vale la pena simular

| Comportamiento | Descripción | Valor |
| --- | --- | --- |
| Charla de 5 minutos | 5 a 10 personas en semicírculo, 2 a 5 min, junto al contenedor | Alto: grupo sin movimiento, caso de oclusión |
| Colero o señalero | De pie en el borde del botadero o en el cruce. Levanta un brazo. | Alto: persona dentro de zona controlada |
| Topógrafo con trípode | Se detiene 20 a 60 s. Un ayudante sostiene un jalón. | Medio: persona quieta, objeto alto delgado |
| Ruta peatonal | Estacionamiento a contenedor, a frente, a refugio | Alto: ya existe |
| Refugio | Persona entra a un contenedor o a un refugio y deja de verse | Medio |
| Conductor se baja | Baja de la camioneta, camina 5 a 10 m | Medio: persona junto a vehículo |
| Mecánico bajo un equipo detenido | Persona agachada junto a un tractor con baliza | Bajo |

## 5. Relieve y paisaje del norte de Chile

### 5.1 Aspecto del suelo y del fondo

Estas descripciones son de memoria [M] y del examen de imágenes públicas descritas con palabras. Los colores son aproximados.

| Elemento | Descripción | RGB aproximado |
| --- | --- | --- |
| Suelo de plataforma | Ocre claro, con grava | (190, 160, 120) a (215, 180, 135) |
| Camino de acarreo | Gris pardo, compactado, con huellas oscuras | (150, 130, 110) a (170, 150, 125) |
| Material estéril en botadero | Pardo rojizo con bloques grises | (140, 105, 80) a (165, 125, 95) |
| Roca expuesta del banco | Gris, ocre y rojizo con vetas verdosas o blancas | (120, 110, 100), (170, 120, 85), (200, 190, 170) |
| Mineral oxidado | Verde azulado y negro en parches | (80, 120, 105), (45, 45, 45) |
| Cerros lejanos | Marrón rojizo y violáceo, laderas largas | (150, 110, 95) a (125, 100, 110) |
| Volcán lejano | Cono simétrico, cima blanca o gris claro | (200, 195, 200) cima |
| Salar | Costra blanca con tonos rosados | (235, 230, 225) |
| Cielo de día | Azul profundo arriba, más claro y pálido en el horizonte | (90, 140, 210) a (180, 200, 225) |

Hechos de contexto: Lascar mide 5.592 m y es un volcán activo del norte de Chile [R] geoexpro, earthobservatory. Una sal blanca cubre en capa fina parte de la roca roja del desierto [R]. No hay vegetación a 3.000 m en esa zona [M]. La imagen actual del prototipo usa cajas verticales de color pardo como cerros. Un silueta de ladera larga se vería más real.

### 5.2 Geometría de un rajo y de un camino

| Parámetro | Rango | Fuente |
| --- | --- | --- |
| Altura de banco | 10 a 15 m (ejemplos de estudios) | [R] canadianminingjournal, ACG |
| Ancho de berma de banco | 6 a 7,5 m | [R] |
| Ángulo entre rampas | 45° (un caso) | [R] |
| Ancho de rampa | 30 a 40 m (estudios genéricos). Regla: al menos 2 camiones mayores. | [R], [V] DS 132 art. 350 |
| Pendiente de rampa | 8 a 12 %. Máximo citado: 15 %. Límite: el del fabricante. | [R] U. de Chile, PSU. [V] DS 132 art. 125 |
| Velocidad máxima en camino de tierra | 50 km/h | [V] DS 132 art. 352 |
| Salida de emergencia | Cada 200 m en fuerte pendiente | [V] DS 132 art. 351 |
| Ángulo de reposo del material suelto | 33° a 38° (cerca de 37°) | [M] |
| Pendiente del botadero hacia el borde | Al menos 1 % | [V] DS 132 art. 342 |

Las fuentes de bancos y rampas son estudios genéricos, no datos de Atacama. Los valores varían con el diseño de cada rajo. Esto es un rango, no una norma.

Sección transversal de un camino de acarreo, de borde a borde: berma exterior (1,8 a 2,4 m de alto, base 3 a 5 m), carril, carril, canal de drenaje (poco usado en desierto), berma interior o talud. Un acopio de material suelto tiene forma de cono truncado con lados de 33° a 38° [M].

### 5.3 Polvo, luz y clima

| Fenómeno | Comportamiento | Fuente |
| --- | --- | --- |
| Polvo de camión | Estela larga detrás de un camión rápido. Se mantiene 20 a 60 s con viento débil. | [M] |
| Aljibe | Riega el camino. El polvo baja unos minutos. El suelo se ve más oscuro mojado. | [M] |
| Viento en el altiplano | Viento de la tarde, fuerte, que levanta polvo. Rachas sobre 50 km/h son posibles. | [M] |
| Camanchaca | Niebla costera. No aplica a 3.000 m en el interior. | [M] |
| Invierno altiplánico | Lluvia o nieve en verano e invierno en ciertos años. Frío bajo 0 °C de noche. | [M] |
| Altitud | Aire seco y claro. Sombras duras. Contraluz fuerte al atardecer. | [M] |
| Noche | Torres de iluminación con cono de luz. Fuera del cono, casi negro. Faros de camión. | [M] |

## 6. Propuesta para la simulación

### 6.1 Componentes por prioridad

La estimación de caras usa 6 caras por caja. El prototipo gasta cerca de 4,1 ms por 4.830 caras. Un presupuesto de 12.000 caras sigue liviano.

| Prioridad | Componente | Valor | Notas de modelado con cajas | Caras |
| --- | --- | --- | --- | --- |
| Alta | Camión rígido grande (793F) | Presentación y oclusión | 14,0 × 7,6 × 1,3 chasis. Tolva 8,0 × 6,8 × 3,0 con visera sobre la cabina. Cabina 2,6 × 2,4 × 2,6 a la izquierda. 4 ruedas negras de 3,6 m de alto. Color amarillo (235, 190, 30). | 200 |
| Alta | Camión articulado (740) | Segunda clase de camión | 2 módulos de 4,3 y 6,0 m, ancho 3,4. Tolva 6,0 × 3,2 × 1,6. 3 ejes. Amarillo. | 150 |
| Alta | Excavadora grande | Radio de giro, oclusión | Orugas 2 × (6,5 × 1,4 × 1,5). Torre 5,5 × 5,0 × 2,0. Cabina 2,0 × 2,0 × 2,4 elevada. Pluma 8,7. Brazo 3,9. Balde 2,6. Amarillo o azul oscuro. | 120 |
| Alta | Camioneta con pértiga, bandera y baliza | Regla de pértiga (art. 247) | Mástil 0,05 × 0,05 × 3,2 con bandera 0,6 × 0,4 naranja. Baliza ámbar emisiva. | 30 |
| Alta | Aljibe | Escenario de polvo | Chasis de camión mediano. Estanque 7,0 × 4,0 × 2,4 azul o blanco. Barra de riego atrás. | 120 |
| Media | Motoniveladora | Escena de camino | Chasis largo 10,6 × 2,6 × 0,8. Cabina atrás. Hoja 4,9 × 0,25 × 0,9 inclinada. | 90 |
| Media | Tractor de orugas | Botadero, plataforma | Orugas 2 × (3,9 × 0,6 × 1,0). Cuerpo 3,5 × 2,4 × 1,2. Cabina 1,8 × 1,8 × 1,8. Hoja 4,3 × 0,5 × 1,8 adelante. Desgarrador atrás. | 90 |
| Media | Cargador frontal | Frente de acopio | Chasis articulado 2 módulos. Balde 5,7 × 2,0 × 1,5. Cabina alta. | 140 |
| Media | Rodillo compactador | Plataforma | Tambor 2,2 × 2,2 × 2,2. Cuerpo 2,3 × 2,3 × 2,0. Cabina. | 60 |
| Media | Bus de personal y camión de combustible | Zona de instalación | Caja 12 × 2,5 × 3,0 con franja. Estanque cilíndrico como caja 5 × 2,2 × 2,2. | 80 |
| Media | Barreras New Jersey, delineadores, topes | Zonas y cruces | Módulos 3,0 × 0,6 × 0,8. Poste 0,1 × 0,1 × 1,1 con banda. | 20 por unidad |
| Media | Señalización de velocidad y de cruce | Reglas de zona | Panel 1,0 × 0,08 × 0,8 sobre poste de 2 m. | 12 |
| Baja | Perforadora | Presentación | Chasis 5,6 × 6,0 × 2,5 sobre orugas. Mástil 0,8 × 0,8 × 16 inclinado. Naranja. | 100 |
| Baja | Baños, generador, contenedor oficina | Ambiente de instalación | Cajas simples. | 30 por unidad |

### 6.2 Comportamientos y escenarios nuevos

| Escenario | Qué muestra | Valida |
| --- | --- | --- |
| Ciclo de carguío: camión entra en reversa, excavadora carga 3 a 4 pasadas, camión sale | Giro de la pluma, radio de giro, camión detenido | Persona en el radio de giro; persona cerca de vehículo |
| Aljibe pasa por el camino | El polvo baja 30 a 60 s | Visibilidad con polvo |
| Motoniveladora en el camino | Vehículo lento con hoja, a 8 km/h | Persona cerca de vehículo en movimiento |
| Charla de 5 minutos | Grupo de 6 a 8 personas quietas | Oclusión, conteo de personas |
| Señalero en el cruce | Persona con chaleco en el cruce, con camión que pasa | Persona en zona controlada |
| Vehículo detenido con calzos | Camión estacionado con cuñas | Estado de vehículo detenido |
| Camioneta entra sin pértiga | Vehículo menor sin pértiga en el área de camiones | Hallazgo propuesto 1 |
| Cambio de turno | Bus llega, 10 a 20 personas bajan | Aglomeración |
| Camión rígido en el botadero | Camión retrocede al borde con colero | Cordón de borde, persona en borde |

### 6.3 Tipos de hallazgo propuestos (NO están en el contrato)

Esta lista es una propuesta. No asume que se construirá.

| ID | Hallazgo propuesto | Origen |
| --- | --- | --- |
| P1 | Vehículo menor sin pértiga ni baliza en un área de equipos de gran tonelaje | [V] DS 132 art. 247 |
| P2 | Persona sin distintivos reflectantes en un área de equipos | [V] DS 132 art. 121 |
| P3 | Persona dentro del radio de giro de una excavadora en operación | [M] |
| P4 | Persona a menos de 3 m del borde de un botadero con camión en maniobra | [M] |
| P5 | Vehículo detenido sin calzos en pendiente | [M] |
| P6 | Camión que supera la velocidad de la zona | [V] art. 352 (límite 50 km/h) |
| P7 | Aglomeración de personas junto a una vía | [M] |
| P8 | Visibilidad reducida por polvo bajo un umbral | Requerimientos Torre de Control HSS |
| P9 | Obstáculo en el camino de acarreo | [M] |

### 6.4 Mejoras de paisaje

| Mejora | Detalle | Costo |
| --- | --- | --- |
| Relieve con bancos | Escalones de 10 a 15 m de alto y 6 a 8 m de ancho en el fondo. Cajas planas en escalera. | 100 a 300 caras |
| Cerros lejanos | Siluetas de laderas largas (prismas con cima inclinada) y 1 volcán de cima clara a 800 a 1.500 m | 100 a 200 caras |
| Variación de color del suelo | Baldosas de 4 m con 3 a 4 tonos de ocre y gris. Bandas de rojizo. | 0 caras |
| Huellas en el camino | Dos franjas oscuras de 0,3 m por carril, en las baldosas del camino | 100 a 300 caras planas |
| Cielo en degradé | Azul profundo arriba, pálido en el horizonte | 0 caras |
| Sol y sombra | Sol bajo al atardecer. Mancha de sombra alargada hacia el lado opuesto. | Código del renderizador |
| Botaderos y acopios | Cono truncado de 33° a 38°, color más oscuro y rojizo | ya existe, ajustar |

### 6.5 Qué NO hacer

- No uses texturas ni imágenes de sitios reales. El renderizador pinta colores planos.
- No copies una imagen satelital. Úsala solo como descripción en palabras.
- No pongas GPU, WebGL ni un motor 3D. El diseño depende de CPU (`04_mundo_3d.md`).
- No modeles rasgos de personas, rostros ni identidades (PR-1, PR-6).
- No uses el color del casco como regla de detección. Cada empresa define su código.
- No agregues marcas, logos ni nombres de clientes en equipos. Usa colores genéricos.
- No uses estas cifras para decidir lente o distancia de detección.

### 6.6 Estado después de la Fase 9 (2026-11-12)

Detalle de lo construido: `04_mundo_3d.md`, sección 4.1.

| Propuesta | Estado | Motivo |
| --- | --- | --- |
| Camión rígido grande, camión articulado, excavadora, camioneta con pértiga y baliza, aljibe | Hecho | Prioridad alta |
| Motoniveladora, tractor de orugas, cargador frontal, rodillo, bus, camión de combustible | Hecho | Prioridad media |
| Barreras New Jersey, delineadores, calzos, señales de velocidad y de exclusión | Hecho | Prioridad media |
| Baños, generador, contenedor oficina, torre de iluminación con 4 lámparas | Hecho | Prioridad baja, costo bajo |
| Perforadora | Postergado | Prioridad baja. No aparece en un frente de carguío |
| Ciclo de carguío (espera, retroceso, pasadas, salida, descarga en botadero) | Hecho | Escenario `p01-frente-carguio` |
| Aljibe en el camino | Hecho | Camino mojado que seca en 150 s. Un camión sobre camino mojado no levanta polvo |
| Motoniveladora en el camino | Hecho | 2,2 m/s (8 km/h) en la berma del camino |
| Charla de 5 minutos | Hecho | 6 personas en semicírculo y 1 supervisor |
| Señalero en el cruce | Hecho | Persona con paleta que levanta el brazo |
| Topógrafo con trípode y ayudante con jalón | Hecho | Roles de dibujo `surveyor` y `rodman` |
| Vehículo detenido con calzos | Hecho | Camionetas estacionadas con calzos |
| Camioneta sin pértiga, cambio de turno, camión en botadero con colero | Postergado | Necesitan reglas o hallazgos nuevos. Quedan como propuesta |
| Hallazgos propuestos P1 a P9 | Rechazado en esta fase | La fase no cambia el contrato ni las reglas del detector |
| Relieve con bancos, cerros lejanos y volcán, color del suelo, huellas, cielo en degradé, sol y sombra, pilas con ángulo de reposo | Hecho | Sección 6.4 |
| Bermas según la rueda del camión mayor | Hecho | 2,4 m (2/3 de la rueda) en los caminos |
| Texturas o imágenes de sitios reales | Rechazado | Sección 6.5. El grano del suelo es procedural |

## 7. No verificado

- Dimensiones exactas de aljibe 777, motoniveladora (largo), cargador 994K y articulado 740. Las fuentes dan unidades dudosas en pies.
- Ancho de hoja del tractor D10T2. Ninguna fuente lo mostró.
- Largo total de una PC2000-11. El dato viene de un listado de dealer.
- Alturas de banco, ancho de berma y de rampa de Atacama. Solo hay estudios genéricos de otros sitios.
- Diámetro real de los neumáticos 40.00R57 y 29.5R25. Es dato de memoria.
- Colores de casco por cargo. Cada empresa fija su código.
- Cuadrillas por frente: el dato es de práctica y de avisos laborales, no de un estándar.
- Texto vigente del DS 132. La numeración puede haber cambiado.
- Zona ciega del 793F. No encontré un informe de visibilidad.
- Efectos de viento, polvo y nieve en el altiplano: no hay fuente primaria revisada.
- Revisé imágenes públicas solo con palabras. No guardé ni copié ninguna.

## 8. Fuentes

Las URLs genéricas se leyeron en esta sesión, salvo las marcadas como extracto.

**Reglamento (DS 132)**

- [V] <https://www.sonami.cl/v2/wp-content/uploads/2015/10/Decreto-Ley-N%C2%B0-132-Reglamento-de-Seguridad-Minera-modificado-por-Decretro-N%C2%B0-34.pdf> (texto leído con `pdftotext`)
- [R] <https://www.bcn.cl/leychile/navegar?idNorma=1173011> (texto consolidado; la página no cargó)

**Camiones y máquinas**

- [V] <https://www.codeready.org/mining-dump-trucks/cat-mining-trucks/cat-793f-tier-4-haul-truck>
- [V] <https://www.codeready.org/mining-dump-trucks/cat-mining-trucks/cat-785-haul-truck>
- [V] <https://www.ritchiespecs.com/model/caterpillar-740-articulated-dump-truck>
- [V] <https://www.ritchiespecs.com/model/caterpillar-16m3-motor-grader>
- [V] <https://ritchiespecs.com/model/caterpillar-994k-wheel-loader>
- [V] <https://www.komatsu.com/en-us/products/equipment/excavators/surface-mining-excavators/pc2000-11>
- [R] <https://www.ritchiespecs.com/model/komatsu-pc2000-8-hydraulic-excavator>
- [R] <https://tractordata.com/industrial-tractors/000/5/2/522-caterpillar-d10t-dimensions.html>
- [R] <https://www.warrencat.com/new/equipment/off-highway-trucks/water-trucks/cat-water-solutions-777-07-off-highway-water-truck/>
- [R] <https://www.epiroc.com/en/products/drill-rigs/surface-blasthole-drill-rigs/pv-271>
- [R] <https://atlascopco.com/en-us/construction-equipment/products/light-towers-us/hilight-e4-plus>
- [R] <https://l-lynch.com/uploads/Product%20Specification%20Sheets/Lynch-DUMPTRUCKS-CAT-745(STAGEV).pdf>

**Geometría de rajo y caminos**

- [R] <https://www.canadianminingjournal.com/featured-article/cerro-colorado>
- [R] <https://papers.acg.uwa.edu.au/d/2063_109_Ceron/109_Ceron.pdf>
- [R] <https://repositorio.uchile.cl/bitstream/handle/2250/173849/Optimum-ramp-design-in-open-pit-mines.pdf?sequence=1>
- [R] <https://www.deswik.com/whitepapers/guidelines-and-considerations-for-open-pit-designers>

**EPP y personas**

- [R] <https://www.sonami.cl/v2/wp-content/uploads/2016/03/13.guia-buenas-practicas.pdf>
- [R] <https://www.mch.cl/el-enfasis-en-elementos-de-seguridad-minera/>
- [R] <https://nuevo.achs.cl/docs/librariesprovider2/empresa/centro-de-fichas/trabajadores/t.pdf>

**Paisaje y visibilidad**

- [R] <https://geoexpro.com/geological-treasures-of-the-puna-plateau/>
- [R] <https://earthobservatory.nasa.gov/IOTD/view.php?id=4123>
- [R] <https://eurogip.fr/en/earth-moving-machinery-the-en-iso-5006-standard-revised-for-improved-operator-s-visibility/>
