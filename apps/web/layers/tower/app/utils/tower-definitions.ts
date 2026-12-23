// Short KPI definitions for the tooltips (02_indicadores.md).
export const KPI_DEFINITIONS: Record<string, string> = {
  'IND-01': 'Hallazgos críticos publicados en el período. Cuenta eventos, no personas.',
  'IND-10': 'Hallazgos sin decisión humana. Alerta si el más antiguo supera 30 min.',
  'IND-03': 'Observaciones con casco y chaleco / observaciones totales × 100. Una observación es un track anónimo por zona y hora.',
  'KPI-15': 'Críticos publicados en 2 min o menos desde la captura en el borde.',
  'KPI-11': 'Tiempo con datos / tiempo comprometido de los puntos activados. Las mantenciones programadas no cuentan.',
  'KPI-04': 'Puntos activados que envían datos. El tope contractual es 10 puntos.',
  'IND-20': 'Cámaras que envían snapshots. Cada punto tiene de 1 a 8 cámaras: panorámicas fijas y cámaras PTZ.',
  'IND-24': 'Snapshots recibidos / snapshots esperados hoy (1 cada 30 s por cámara).',
  'IND-31': 'Incidentes técnicos abiertos y en riesgo de SLA.',
  'IND-25': 'Uso del volumen de 60 días de retención.',
}
