# Medios de ejemplo de la Ola 1

Esta carpeta la genera el simulador 3D (`make media`). No la edites a mano.

- Todo el material es sintético: cada cuadro sale del mundo 3D. No hay videos ni imágenes reales de la faena.
- No sirve para entrenar modelos de visión. Las personas son cajas sin rasgos.
- Cada escena tiene 3 archivos: `<base>.mp4`, `<base>_miniatura.jpg` y `<base>.json` (anotaciones por cuadro).
- La carpeta no entra en git (ADR 0011).
- `make dev` monta esta carpeta en `/media/ola1`. Para usar otra carpeta, define `OLA1_SYNTHETIC_MEDIA_DIR` en `.env`.

Para generar otra vez:

1. Ejecuta `make media` para completar las escenas que faltan.
2. Ejecuta `make media MEDIA_ARGS=--force` para reemplazar todas las escenas.
