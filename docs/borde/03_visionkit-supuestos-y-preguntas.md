# 3. `visionkit`: qué es, supuestos y preguntas

PRECAUCIÓN: el equipo no tiene `visionkit`. Todo este documento viene de lo que `camera-lab` (`623d02c`) declara y de cómo lo llama. No viene del código de `visionkit`.

## 3.1 Qué es, según `camera-lab`

- Un SDK de modelos de visión, en otro repositorio, privado. No está en PyPI.
- Entrega 4 capacidades al banco:
  - Anonimización de rostros.
  - Personas con casco y chaleco.
  - Casco y chaleco sobre recuadros que entrega otra fuente.
  - Uso de celular por persona.
- Se instala desde su carpeta o desde un archivo `.whl` de una carpeta de entrega. Los modelos llegan en otra carpeta.
- Exige una llave de licencia (`~/.visionkit/license.key` o la variable `VISIONKIT_LICENSE`). El celular tiene una entrada propia en la llave.
- Es la única fuente de anonimización verificada de `camera-lab`. Sin `visionkit`, el banco no entrega video ni fotos.
- El plan FAT de `camera-lab` lo describe como un SDK propio y dice que usa solo modelos de licencia permisiva. Sin verificar.
- Sin verificar: quién es el dueño. El nombre "VisionKit de KA Software" no aparece en ningún archivo de texto de `camera-lab`.

Límites que `camera-lab` declara:

- El celular pequeño se detecta cerca de 34 % de las veces. A la altura de un mástil, ese es el caso normal.
- Pide versiones de `numpy` y `onnxruntime` que no existen para Python 3.10. En la ZED Box se instala sin sus dependencias. Eso no está probado.
- Sin llave corre en modo evaluación: marca de agua y corte a los 60 s o a los 1800 cuadros. En ese modo, el banco marca la fuente como no disponible.

## 3.2 Superficie de API que `camera-lab` usa

Rutas relativas a `modules/fuente_visionkit/src/camera_lab_fuente_visionkit/` de `camera-lab`, salvo indicación.

| Llamada | Qué espera `camera-lab` | Archivo y línea |
| --- | --- | --- |
| `visionkit.Anonymizer(method=, padding=0.25)` | Un objeto que recibe un cuadro BGR y devuelve el cuadro, o una tupla con el cuadro primero | `adapters.py:42`, `adapters.py:62` |
| `visionkit.PPEDetector(require=, process_fps=, min_confidence=)` | Un objeto que se llama con `(bgr, timestamp=)` | `adapters.py:47`, `adapters.py:93`, `adapters.py:107` |
| Resultado de `PPEDetector` | `.persons`; cada persona con `.box` (`x1`, `y1`, `x2`, `y2` en píxeles), `.track_id`, `.helmet` y `.vest` (verdadero, falso o nulo) | `adapters.py:114` a `adapters.py:122` |
| `PPEDetector.warmup(person_detector=False)` | Carga los modelos sin el detector de personas | `adapters.py:159` |
| `PPEDetector.classify_persons(bgr, boxes, track_ids=, timestamp=)` | `.persons` con 1 persona por recuadro, en el mismo orden | `adapters.py:169` a `adapters.py:173` |
| `PPEDetector.reset()` | Borra el estado por número de seguimiento | `adapters.py:179` |
| `visionkit.PhoneUsageDetector(sustain_seconds=)` | Se llama con `(bgr, timestamp=)`; cada persona con `.box`, `.track_id`, `.using_phone` y `.kind` | `adapters.py:69`, `adapters.py:220`, `adapters.py:232` a `adapters.py:245` |
| `visionkit.errors.EvaluationLimitReached` | Excepción del límite de evaluación | `adapters.py:26` |
| `visionkit.licensing.is_entitled(nombre)` | Verdadero o falso para `anonymize`, `ppe` y `phone` | `__init__.py:20`, `__init__.py:32`, `adapters.py:194` |
| `visionkit.licensing.LICENSE_FILE`, `verify_key(llave)` | Ruta del archivo; un objeto con `.solutions`, `.customer` y `.expires` | `status.py:21`, `status.py:37` a `status.py:48` |
| `visionkit.models.model_path(nombre)`, `visionkit.ort_session.open_session(ruta, None)` | Comprobación de la GPU con el modelo `yunet_face` | `status.py:65` a `status.py:67` |
| `visionkit.models.is_cached(nombre)` | Verdadero si el modelo está en el equipo | `core/src/camera_lab_core/kit/verify.py:56` |

El banco fija la confianza en 1.0 para cada persona (`adapters.py:122`) y declara `real_score = False` (`adapters.py:79`).

## 3.3 Supuestos

| Nº | SUPUESTO | Qué pasa si es falso |
| --- | --- | --- |
| S1 | La tabla 3.2 es toda la API que la integración necesita | El doble necesita más llamadas. `hss-edge` no cambia |
| S2 | `visionkit` no entrega una confianza real | Si la entrega, `camera-lab` la puede pasar y el valor fijo desaparece |
| S3 | `visionkit` es de un tercero, con licencia no abierta y una llave que vence (peor caso) | Si es de GC-HUB SpA, el riesgo de la llave y de la entrega baja |
| S4 | Sin llave vigente, el banco no entrega video | Ninguna consecuencia para `hss-edge`: ya informa la cámara como caída |
| S5 | La anonimización tapa solo rostros y no es irreversible por diseño | TBD-04 sigue abierto en los 2 casos |
| S6 | `visionkit` no está probado en la ZED Box | La etapa 5 empieza con esa prueba |

## 3.4 El doble de prueba

- Implementa solo la tabla 3.2. No ejecuta ningún modelo.
- Las personas salen del mundo simulado: el doble lee el código de cuadro del flujo `lab-p01-pan1` y pide al simulador la verdad de ese cuadro (recuadro, cabeza, casco, chaleco y celular de cada persona).
- ADVERTENCIA: el anonimizador del doble no es un anonimizador. Cubre con un parche plano las cabezas que informa el simulador y estampa el aviso "DOBLE DE PRUEBA - SOLO VIDEO SIMULADO" al pie de cada cuadro. Sin código de cuadro o sin verdad, entrega un cuadro negro.
- Exige `VISIONKIT_STANDIN_SIMULATED_ONLY=1`. Sin la variable, el banco queda sin fuente y sin video.
- No valida ninguna llave: `verify_key` siempre falla. La página de salud del banco muestra que no hay llave.
- El doble no es `visionkit` y no copia su código. Entra al repositorio en la etapa 3, en `apps/edge/dev/visionkit_standin/`.

## 3.5 Preguntas para quien mantiene `visionkit`

(B) marca una pregunta que bloquea una etapa.

Acceso y entrega:

1. (B, etapa 5) ¿Dónde está el repositorio de `visionkit`? ¿Hay acceso de lectura, o un `.whl` con su versión?
2. (B, etapa 5) ¿Quién emite la llave de licencia? ¿Qué capacidades incluye, cuándo vence y a qué equipo queda atada?
3. ¿Los pesos de los modelos vienen en el paquete o se descargan aparte? ¿Desde dónde?

Propiedad y licencias:

4. (B, ADR 0033) ¿De quién es `visionkit`: de GC-HUB SpA, de una persona o de un tercero? ¿Bajo qué licencia lo recibe GC-HUB?
5. (B, ADR 0033) ¿Cuál es la lista exacta de modelos, con la licencia del código, de los pesos y de los datos de entrenamiento de cada uno?
6. ¿Algún modelo o dato tiene restricción de uso comercial?
7. ¿La llave es un control comercial o técnico? ¿Qué pasa en terreno si la llave vence o el equipo no tiene red?

Interfaz técnica:

8. ¿Cuál es la API pública estable y cómo se versiona? `camera-lab` fija `visionkit>=0.1,<0.2`.
9. ¿Qué entrega cada detección: recuadro, confianza real, identificador de seguimiento?
10. ¿La anonimización es irreversible? ¿Qué cubre: rostros, cuerpo completo, patentes?
11. ¿Qué pasa si el anonimizador no encuentra un rostro que sí existe? ¿Hay una medida de rostros no tapados?

Plataforma y rendimiento:

12. (B, etapa 5) ¿Corre en la ZED Box (Orin NX, JetPack 6, Python 3.10)? ¿Con qué versiones de `numpy` y `onnxruntime`?
13. ¿Cuántos cuadros por segundo y cuánta memoria usa con 2 panorámicas y 3 PTZ?
14. ¿Hay plan de pasar a TensorRT en Jetson?

Exactitud y validación:

15. ¿Con qué datos se midió cada modelo? ¿Hay medidas en polvo, contraluz y noche?
16. ¿Hay medidas a la distancia y altura de un mástil, no solo de laboratorio?
17. ¿Existe un conjunto de prueba sin datos bajo NDA?

Operación:

18. ¿Cómo se actualiza un modelo en un equipo en terreno? El ADR 0028 define la actualización del borde con `modelVersion`.
19. ¿Quién mantiene `visionkit` y con qué plazo corrige una falla?

Las etapas 1 a 3 del ADR 0033 no dependen de ninguna respuesta.
