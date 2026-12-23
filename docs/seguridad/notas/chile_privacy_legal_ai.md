# Requisitos legales, de privacidad y de gobierno de IA: videovigilancia con IA para la seguridad de trabajadores en una faena minera de BHP en Chile (estado al 4 de diciembre de 2026)

Esto no es asesoría legal. Las notas usan fuentes primarias cuando fue posible: el texto de la Ley 21.719 en el Diario Oficial y los dictámenes de la DT. Si una afirmación sale de un blog o de un resumen de terceros, lo indico. Investigación hecha el 2026-12-04.

DO = Diario Oficial. Texto primario de la Ley 21.719: [DO 13-12-2024, CVE 2583630](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf). Texto refundido en BCN: [Ley Chile idNorma=1209272](https://www.bcn.cl/leychile/navegar?idNorma=1209272).

---

## 1. Ley 21.719 (protección de datos personales): vigencia y obligaciones relevantes

### Takeaway
**HALLAZGO CRÍTICO: la Ley 21.719 NO entró en vigencia el 1 de diciembre de 2026.** La Ley 21.855 se publicó el 23-11-2026 y posterga la vigencia al **15 de octubre de 2027**. Hasta esa fecha rige la Ley 19.628 antigua, que es mucho más débil. Aun así, conviene diseñar GC-HUB para la 21.719, por tres motivos: el contrato con BHP durará más allá de octubre de 2027, hará falta una DPIA, la vigilancia sistemática encaja en el art. 15 ter y GC-HUB actúa como "encargado" (art. 15 bis).

### Cited Findings

**Vigencia**
- La Ley 21.719 se publicó en el DO el 13-12-2024. Su artículo primero transitorio fijó la vigencia original al 1-12-2026, 24 meses después de la publicación. — [Eguiguren Abogados](https://www.eguigurenyabogados.cl/newsletter/modificaciones-prorroga-regimen-ley-datos-personales); [orbixconsultor](https://orbixconsultor.cl/guias/vigencia-ley-21719)
- Boletín 18.623-07: el Senado lo aprobó el 28-10-2026 (33 votos contra 6). La Cámara lo despachó sin cambios el 17-11-2026. La nueva fecha es el 15-10-2027 (el Ejecutivo había propuesto el 1-12-2027). — [Garrigues](https://www.garrigues.com/es_ES/noticia/senado-chileno-aprueba-proyecto-ley-busca-postergar-15-octubre-2027-entrada-vigencia-nueva); [thenextsecurity.cl, 18-11-2026](https://www.thenextsecurity.cl/insights/congreso-despacha-postergacion-ley-21719-octubre-2027/)
- La postergación quedó como **Ley 21.855**: promulgada el 19-11-2026 y publicada en el DO el 23-11-2026 (edición 44.606). Vigencia de la 21.719: 15-10-2027. — [impulsify.cl](https://impulsify.cl/impulsos/ley-21719-datos-personales-entrada-en-vigencia), que enlaza el [PDF del DO 23-11-2026](https://www.diariooficial.interior.gob.cl/publicaciones/2026/11/23/44606/01/2907953.pdf). PRECAUCIÓN: no abrí el PDF del DO. La confirmación viene de un sitio secundario y de varias fuentes que coinciden ([atuzcorp](https://atuzcorp.com/blog/ley-21719-postergacion-octubre-2027/), [tusdatosprotegidos](https://tusdatosprotegidos.cl/blog/postergacion-ley-21719-octubre-2027)).
- La Ley 21.855 también amplía el Consejo de la Agencia de 3 a 5 consejeros, con mandatos de 6 años. La primera designación debe estar hecha a más tardar el 15-01-2027. La amonestación en lugar de multa durante el primer año sigue reservada a las empresas de menor tamaño. La Cámara rechazó extenderla a todas las empresas (60 votos a favor, 48 en contra y 33 abstenciones). — [impulsify.cl](https://impulsify.cl/impulsos/ley-21719-datos-personales-entrada-en-vigencia); [thenextsecurity.cl](https://www.thenextsecurity.cl/insights/congreso-despacha-postergacion-ley-21719-octubre-2027/)

**Definiciones (art. 2, texto primario DO)**
- Un dato es personal si la persona es identificable. Para decidirlo se consideran "todos los medios y factores objetivos que razonablemente se podrían usar para dicha identificación en el momento del tratamiento". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La letra g) define los datos sensibles. Incluyen "los datos relativos a la salud, al perfil biológico humano, los datos biométricos" y la afiliación sindical, entre otros. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La letra w) define la elaboración de perfiles como el tratamiento automatizado para evaluar aspectos personales. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Art. 16 ter, datos biométricos: son los "obtenidos a partir de un tratamiento técnico específico, relativos a las características físicas, fisiológicas o conductuales [...] que permitan o confirmen la identificación única", "tales como [...] los rasgos de la mano o faciales y la voz". Para tratarlos, el responsable informa 4 puntos: (a) el sistema biométrico, (b) la finalidad específica, (c) el período de uso y (d) la forma de ejercer los derechos. Sin consentimiento, solo se pueden tratar en los casos del art. 16 bis inciso 2. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- El art. 16 bis prohíbe tratar y ceder datos de salud o de perfil biológico recolectados "en el ámbito laboral, [...] de seguridad o identificación", salvo una autorización legal expresa. Como excepción, permite el tratamiento "para fines de medicina preventiva o laboral". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Bases de licitud**
- Art. 13: el tratamiento sin consentimiento es lícito si hay una (b) obligación legal, (c) la ejecución de un contrato con el titular o (d) un "interés legítimo del responsable o de un tercero, siempre que con ello no se afecten los derechos y libertades del titular". En el caso (d), el titular "podrá exigir siempre ser informado sobre [...] el interés legítimo". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Art. 16, datos sensibles sin consentimiento, letra e): se permite cuando el tratamiento sea "necesario para el ejercicio de derechos y el cumplimiento de obligaciones del responsable o del titular de datos, en el ámbito laboral [...] y se realice en el marco de la ley". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Art. 3 fija los principios. Los más relevantes aquí son la finalidad (b: "fines específicos") y la proporcionalidad (c: datos "limitados estrictamente"). — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Decisiones automatizadas**
- Art. 8 bis: el titular tiene derecho "a oponerse y a no ser objeto de decisiones basadas en el tratamiento automatizado [...] que produzca efectos jurídicos en él o le afecte significativamente". Las excepciones son 3: contrato, consentimiento expreso o ley con salvaguardas. Aun en esos casos, el responsable debe "adoptar las medidas necesarias para asegurar los derechos y libertades del titular, su derecho a la información" (el texto sigue). — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- El deber de información del art. 14 ter, letra l), incluye "la existencia de decisiones automatizadas, incluida la elaboración de perfiles". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Los derechos del titular son acceso, rectificación, supresión, oposición, portabilidad y bloqueo temporal. A ellos se suma la protección frente a decisiones automatizadas. — [impulsify.cl](https://impulsify.cl/impulsos/ley-21719-datos-personales-entrada-en-vigencia) (resumen secundario)

**Seguridad (art. 14 quinquies)**
- El responsable adopta medidas según "el estado actual de la técnica y los costos", y según la naturaleza, el alcance, el contexto y los fines del tratamiento. Las medidas deben asegurar "la confidencialidad, integridad, disponibilidad y resiliencia". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La ley lista medidas concretas: (a) "la seudonimización y el cifrado"; (b) la confidencialidad, integridad, disponibilidad y resiliencia permanentes; (c) la restauración rápida de la disponibilidad después de un incidente; y (d) un "proceso de verificación, evaluación y valoración regulares de la eficacia" de las medidas. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- **Inversión de la carga de la prueba**: después de un incidente, "corresponderá al responsable acreditar la existencia y el funcionamiento de las medidas de seguridad". — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Art. 14 septies: la Agencia fijará los estándares mínimos diferenciados por instrucción general. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Notificación de vulneraciones (art. 14 sexies)**
- El responsable reporta a la Agencia "por los medios más expeditos posibles y sin dilaciones indebidas" cuando exista "un riesgo razonable para los derechos y libertades de los titulares". La ley **no fija un plazo en horas**. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf); [preyproject](https://preyproject.com/es/blog/notificacion-de-brechas-de-datos-personales)
- El responsable debe registrar cada vulneración: naturaleza, efectos, categorías de datos, número aproximado de titulares y medidas adoptadas. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Si la vulneración afecta datos sensibles, también se comunica a cada titular, en lenguaje claro. Si eso no es posible, se publica un aviso en un medio de alcance nacional. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Encargado de tratamiento (art. 15 bis): aplica a GC-HUB como proveedor**
- El encargado trata los datos solo según las instrucciones del responsable. Si los trata para otro fin, o los cede sin autorización, pasa a ser responsable y responde solidariamente. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- El contrato debe indicar el objeto, la duración, la finalidad, el tipo de datos, las categorías de titulares y los derechos y obligaciones de las partes. El encargado no subcontrata sin una autorización específica y por escrito. Si subcontrata, sigue siendo solidariamente responsable. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- El encargado cumple los arts. 14 bis y 14 quinquies (seguridad). También **reporta toda vulneración al responsable**. Al terminar el servicio, suprime o devuelve los datos. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Evaluación de impacto (art. 15 ter)**
- Es obligatoria antes de empezar el tratamiento si hay un probable alto riesgo, según la naturaleza, el alcance, el contexto, la "tecnología utilizada" o los fines. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Siempre se exige en estos casos: (a) evaluación sistemática con decisiones automatizadas o perfiles que produzcan efectos jurídicos significativos; (b) tratamiento masivo o a gran escala; (c) "observación o monitoreo sistemático de una zona de acceso público"; (d) datos sensibles en las excepciones al consentimiento. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La Agencia publicará una lista orientativa y las orientaciones mínimas. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Transferencia internacional (arts. 27 y 28): aplica a Azure fuera de Chile**
- La transferencia es lícita en 3 casos: (a) a un país adecuado; (b) con cláusulas contractuales, normas corporativas vinculantes u otros instrumentos con garantías adecuadas; (c) con un modelo de cumplimiento o una certificación. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La Agencia determinará los países adecuados y aprobará cláusulas modelo. Las cláusulas aprobadas "no requerirán ninguna otra garantía adicional ni autorización". La lista de países y los modelos se publicarán en la web de la Agencia. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Modelo de prevención y delegado (arts. 49 a 51)**
- El modelo de prevención es voluntario. Si se adopta, incluye un delegado de protección de datos, un inventario de datos y titulares, la identificación de los procesos de riesgo, protocolos, un reporte interno y el reporte a la Agencia para el art. 14 sexies, y sanciones internas. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- La regulación interna del modelo entra en los contratos de trabajo o de servicios, o en el **reglamento interno** (arts. 153 y siguientes del Código del Trabajo), con la publicidad del art. 156. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Un modelo certificado (art. 51) es una atenuante (art. 36 N° 5). La autodenuncia y la colaboración también son atenuantes. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)

**Sanciones (art. 35)**
- Las multas máximas son: leves, amonestación o hasta 5.000 UTM; graves, hasta 10.000 UTM; gravísimas, hasta 20.000 UTM. Si no se adoptan las medidas correctivas en 60 días, la multa sube un 50 %. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Si hay reincidencia, la multa puede llegar hasta 3 veces el monto. Si una empresa que no es de menor tamaño reincide en una infracción grave o gravísima, la multa puede llegar al 2 % o al 4 % de los ingresos anuales del último año. — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf). Así se resuelve la discrepancia de los blogs (40.000 o 60.000 UTM): el texto dice "hasta tres veces".

### Inferences
- Las imágenes con rostro difuminado pueden seguir siendo datos personales. Una persona se puede identificar por la contextura, el EPP con nombre o número, el vehículo, el turno, la hora, el punto o la ubicación (art. 2 f). Además, el modelo de visión procesa el fotograma sin difuminar en el borde antes de anonimizarlo, y eso ya es un tratamiento. Por eso conviene tratar el sistema como un tratamiento de datos personales de trabajadores, no como datos anónimos.
- Si GC-HUB no extrae plantillas faciales ni identifica a personas, probablemente no trata datos biométricos (art. 16 ter exige "identificación única"). Detectar EPP, celulares o proximidad no es biometría. El riesgo aparece si una función futura agrega re-identificación, seguimiento entre cámaras (re-ID por apariencia o marcha) o reconocimiento facial: los datos conductuales también cuentan como biométricos.
- La base de licitud probable para BHP es la obligación legal (art. 13 b): el deber de seguridad del art. 184 del Código del Trabajo, la Ley 16.744 y el DS 44. El interés legítimo (art. 13 d) es otra opción, con una ponderación documentada. El consentimiento del trabajador es débil por la asimetría laboral.
- BHP es probablemente el responsable y GC-HUB el encargado. GC-HUB necesita un contrato del art. 15 bis (un DPA). Debe reportar sus vulneraciones a BHP sin demora y fijar contractualmente un plazo en horas que permita a BHP reportar "sin dilaciones indebidas". También debe pedir autorización escrita para usar subencargados como Microsoft/Azure, y suprimir o devolver los datos al final del servicio.
- La DPIA es casi segura por las letras (b) y (a) del art. 15 ter, o por el criterio general de "tecnología utilizada" (IA). La letra (c) habla de zonas de acceso público. Un frente de trabajo minero no lo es, pero el criterio general basta.
- El art. 8 bis aplica si una alerta de la IA produce por sí sola un efecto significativo, por ejemplo una sanción. El principio "la IA sugiere, una persona decide" y el uso "no disciplinario" son las salvaguardas correctas. Conviene documentarlas como control y registrar en la auditoría quién decidió.
- Para Azure fuera de Chile no hay hoy una lista de países adecuados ni cláusulas modelo aprobadas por la Agencia. Recomiendo una región de Azure en Chile (si existe y cubre los servicios), o cláusulas contractuales con garantías equivalentes y documentadas. **SIN VERIFICAR**: el estado de la región Azure Chile Central.

### Gaps
- No abrí el PDF del DO de la Ley 21.855. La confirmación de la publicación del 23-11-2026 viene de fuentes secundarias que coinciden.
- La Agencia aún no publica instrucciones generales: lista de DPIA, estándares de seguridad del art. 14 septies, cláusulas modelo ni países adecuados. No encontré esas publicaciones.
- No revisé el texto completo de los arts. 34 bis a 34 quáter (catálogo de infracciones) ni de los arts. 4 a 11 (detalle de los derechos y plazos de respuesta).

---

## 2. Ley 21.663 (Ley Marco de Ciberseguridad), ANCI y OIV

### Takeaway
Algunas mineras privadas sí fueron calificadas como operadores de importancia vital (OIV). Una fuente de prensa nombra a Minera Los Pelambres. **No pude confirmar si Minera Escondida o BHP Chile están en la nómina.** Si lo están, GC-HUB, como proveedor de TI con acceso a sistemas de la faena, recibirá por contrato las exigencias de un OIV: alerta temprana en 3 h, actualización en 24 h para OIV y SGSI.

### Cited Findings
- La primera nómina final de OIV tiene 915 instituciones (Res. Ex. N° 87 de 2025, DO 17-12-2025). La lista preliminar tenía 1.712. Los sectores mencionados son electricidad, telecomunicaciones, banca, servicios digitales y de TI, prestadores de salud y Estado. Carey no menciona la minería. — [Carey](https://www.carey.cl/anci-publica-nomina-final-de-operadores-de-importancia-vital-oiv); [ANCI](https://anci.gob.cl/noticias/anci-finaliza-el-primer-proceso-de-calificacion-de-operadores-de-importancia-vital/); [trendtic](https://www.trendtic.cl/2025/12/anci-disminuye-de-1712-a-915-los-operadores-de-importancia-vital-oiv/)
- Segunda etapa: 239 OIV de 372 preliminares, publicada en el DO el 24-07-2026 (Res. Ex. N° 187 de 21-07-2026). El total es de 1.154 OIV. — [DO 24-07-2026](https://www.diariooficial.interior.gob.cl/publicaciones/2026/07/24/44507/01/2842835.pdf); [BCN idNorma=1226358](https://www.bcn.cl/leychile/navegar?idNorma=1226358); [ley21663.info (no oficial)](https://ley21663.info/operadores-de-importancia-vital/listado/)
- La prensa informa que Minera Los Pelambres fue calificada como OIV. Minera Zaldívar, Antucoya y Centinela (grupo Luksic) presentaron reclamos de ilegalidad contra la calificación. — [Rio Times](https://www.riotimesonline.com/chile-companies-challenge-cyber-infrastructure-status/); [DF](https://www.df.cl/empresas/actualidad/agencia-de-ciberseguridad-define-mas-de-1-400-empresas-de-importancia). Fuente de prensa; no la verifiqué contra el DO.
- Obligaciones de un OIV: deberes generales de seguridad y de notificación de incidentes. Además: cumplir las directrices de la ANCI, tener un delegado de ciberseguridad, capacitación permanente, un sistema de gestión de seguridad de la información y planes de continuidad operacional. Las multas llegan hasta 40.000 UTM. — [Carey](https://www.carey.cl/anci-publica-nomina-final-de-operadores-de-importancia-vital-oiv)
- Notificación de incidentes (art. 9): **alerta temprana en un máximo de 3 h** desde que se conoce el incidente. **Actualización en 72 h** (24 h para un OIV), con la evaluación inicial, la gravedad y los indicadores de compromiso. **Informe final en 15 días corridos**. Además, el OIV entrega un **plan de acción en un máximo de 7 días corridos**. — [Cariola, Alerta Legal 04-03-2025](https://www.cariola.cl/app/uploads/2025/03/Alerta-Legal_04.03.2025.pdf); [ANCI, presentación SE y OIV](https://anci.gob.cl/documents/4692/PPT_Presentacion_SE_y_OIV_VF.pdf); [texto en BCN](https://www.bcn.cl/leychile/navegar?idNorma=1202434)
- Un incidente con datos personales puede exigir una doble notificación: a la ANCI y al CSIRT por la Ley 21.663, y a la Agencia de Protección de Datos por la Ley 21.719, cuando esta entre en vigencia. — [preyproject](https://preyproject.com/es/blog/doble-notificacion-incidente-ley-21663-ley-21719); [DO 2024, art. 14 sexies, inciso final](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- Una fuente de terceros indica que el plazo para designar al delegado de ciberseguridad venció cerca del 22-09-2026. No está confirmado. — [WebSearch, fuente no oficial](https://surtika.cl/lista-oiv-anci)

### Inferences
- La Ley 21.663 obliga a los servicios esenciales y a los OIV, no directamente a sus proveedores. En la práctica, un OIV traslada a su cadena de suministro los plazos de reporte y los controles. Recomiendo que GC-HUB se prepare para notificar a BHP en minutos u horas, no en días. Así BHP puede cumplir la alerta de 3 h.
- El sector de "servicios digitales y de TI" está en la nómina. Un proveedor SaaS grande podría ser servicio esencial o OIV por sí mismo. Para GC-HUB parece poco probable, pero no lo verifiqué.

### Gaps
- No pude confirmar si Minera Escondida Ltda., BHP Chile Inc. o Spence están en la Res. 87/2025 o en la Res. 187/2026. BCN no cargó y el PDF del DO no se revisó por nombre. Acción: buscar por RUT en la nómina oficial.
- No revisé si la ANCI emitió protocolos o estándares sectoriales para la minería, ni requisitos específicos para proveedores de OIV.

---

## 3. Código del Trabajo, dictámenes de la DT y normativa de seguridad laboral (Ley 16.744, DS 44)

### Takeaway
La DT no autoriza los sistemas de cámaras de antemano. Su doctrina pide 3 condiciones. Primera: una finalidad de seguridad de personas o instalaciones, o una necesidad técnica. Segunda: el control de la actividad del trabajador debe ser solo "accidental", un efecto secundario. Tercera: la regulación debe estar en el Reglamento Interno de Orden, Higiene y Seguridad (RIOHS), con respeto a la dignidad y la proporcionalidad. Un sistema de IA que detecta conductas de trabajadores, como el uso del celular, tensiona el requisito de control "accidental". Ese punto es el principal riesgo laboral del proyecto.

### Cited Findings
- ORD. N° 408 (06-06-2025): "La Dirección del Trabajo no emite autorizaciones de sistemas de monitoreo". La DT puede hacer observaciones en una fiscalización. La finalidad debe ser "velar por la seguridad de las personas o de las instalaciones" o una exigencia técnica de la producción. El control de la actividad del trabajador debe ser una consecuencia técnica inevitable, "pero accidental, en cuanto constituye un efecto secundario". El sistema "debe estar contemplado en el reglamento interno de orden, higiene y seguridad". — [DT, ORD. 408/2025](https://dt.gob.cl/legislacion/1624/w3-article-127893.html)
- ORD. 1093 (2019): cualquier control sobre la actividad del trabajador debe ser una consecuencia técnica inevitable y secundaria, y estar regulado en el reglamento interno. ORD. 5101 (2015) reitera la exigencia del reglamento interno. ORD. 657 (2023) y ORD. 2076 (2020) citan la proporcionalidad y la dignidad y honra como límites. — [Resumen de dictámenes DT (resultado de búsqueda en dt.gob.cl)](https://dt.gob.cl/legislacion/1624/w3-propertyvalue-192793.html); [análisis académico, U. de Valparaíso](https://repositoriobibliotecas.uv.cl/bitstreams/51dc3a78-c80a-44af-8aa3-8857fc07b1e0/download). PRECAUCIÓN: estos números salen de resúmenes de búsqueda. Solo leí completo el ORD. 408.
- La Ley 21.719, art. 49, vincula el cumplimiento de datos con el reglamento interno (arts. 153 y siguientes y 156 del Código del Trabajo). — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- DS 44 (2024) es el reglamento de gestión preventiva de los riesgos laborales. Se publicó el 27-07-2024, rige desde el 01-02-2025 y deroga el DS 40 y el DS 54. Un instrumento central es la Matriz de Identificación de Peligros y Evaluación de Riesgos (MIPER). La fiscalización usa el Formulario Único de Fiscalización (FUF). — [DT](https://dt.gob.cl/portal/1626/w3-article-127643.html); [ISL](https://www.isl.gob.cl/decreto-44/); [ACHS](https://achs.cl/centro-de-noticias/noticia/2025/comenzara-a-regir-el-decreto-44-y-esto-es-lo-que-debes-saber); [Subsecretaría de Previsión Social, ppt](https://previsionsocial.gob.cl/wp-content/uploads/2025/01/PPT-DS-44-08-ENE-2025.pdf)

### Inferences
- **Requisitos que se derivan de lo anterior**, a comparar con GC-HUB:
  1. Incluir el sistema en el RIOHS de BHP o de las empresas contratistas. El RIOHS indica la finalidad (seguridad), las zonas y cámaras, el tipo de analítica, la retención, quién accede y la prohibición de uso disciplinario. Esta es una obligación de BHP o del contratista, no de GC-HUB. GC-HUB debe entregar la información técnica que se necesita para redactarlo.
  2. Las cámaras enfocan zonas de riesgo, no puestos de trabajo individuales. El control de la persona es un efecto secundario. Las métricas agregadas por punto, sin datos por persona, son coherentes con la doctrina de la DT.
  3. No instalar cámaras en baños, vestidores, comedores ni zonas sindicales. Es un criterio clásico de la DT y de la jurisprudencia. **SIN VERIFICAR** en un dictamen leído completo en esta investigación.
  4. Informar a los trabajadores con señalética y comunicación previa. Coordinar con los sindicatos y con el Comité Paritario de Higiene y Seguridad.
  5. La detección de "uso de celular" es la función con más riesgo de considerarse control de la actividad y no de seguridad. Conviene limitarla a las zonas donde el celular es un peligro operacional documentado en la MIPER, por ejemplo la conducción o la cercanía a equipos móviles.
- La Ley 16.744 y el DS 44 dan una base de "obligación legal" para el tratamiento preventivo. La ligadura de cada detección con un peligro de la MIPER refuerza la finalidad y la proporcionalidad.
- El art. 154 bis del Código del Trabajo exige reserva de la información privada del trabajador. Los arts. 5 y 485 protegen sus derechos fundamentales: una vigilancia desproporcionada puede abrir una tutela laboral. Citado desde conocimiento previo; **SIN VERIFICAR** en esta sesión ([Código del Trabajo en BCN](https://www.bcn.cl/leychile/navegar?idNorma=207436)).
- La Ley 21.220 regula el teletrabajo. No parece relevante para cámaras en faena.

### Gaps
- No encontré un dictamen de la DT que trate de forma específica la analítica con IA sobre video de trabajadores.
- No verifiqué en el texto de los dictámenes los plazos de retención de grabaciones exigidos por la DT. No encontré una regla fija.
- No revisé las normas de Sernageomin (DS 132, Reglamento de Seguridad Minera) sobre cámaras o sistemas de detección.

---

## 4. Regulación de IA: Chile (boletín 16.821-19) y la Ley de IA de la UE

### Takeaway
Chile **no tiene una ley de IA vigente**. El proyecto (boletines 16.821-19 y 15.869-19, refundidos) está en segundo trámite en el Senado, y el Gobierno anunció un texto sustitutivo. La Ley de IA de la UE no aplica directamente a una faena en Chile. Sí sirve de referencia si BHP aplica estándares globales: la prohibición del reconocimiento de emociones en el lugar de trabajo rige desde el 02-02-2025. Las obligaciones de alto riesgo del Anexo III (empleo) se postergaron al 02-12-2027.

### Cited Findings
- Chile: la Cámara despachó el proyecto el 13-10-2025. Hoy está en el Senado (segundo trámite). La Comisión de Desafíos del Futuro aprobó la idea de legislar por 4 votos contra 0. Las fuentes no coinciden en la fecha (26-10-2026 o primer informe el 10-11-2026). El plazo de indicaciones se informa al 04-12-2026. La urgencia bajó a simple desde el 01-09-2026. Hay un texto sustitutivo anunciado que no ha ingresado. — [NIVEL4](https://blog.nivel4.com/legislacion/ley-ia-avanza-senado-chile); [parlamento.ai](https://parlamento.ai/cl/bill/16821-19); [ATM Chile](https://www.atmchile.com/insights/regulacion-ia-chile-senado-eu-ai-act); [AI Policy Tracker](https://aipolicytracker.org/policies/chile-proyecto-de-ley-que-regula-los-sistemas-de-inteligencia-artificial-boletin-16821-19)
- Ley de IA de la UE, art. 5(1)(f): prohíbe los sistemas que infieren "emotions of a natural person in the areas of workplace and education institutions". La excepción es "for medical or safety reasons". El art. 5(1)(g) prohíbe la categorización biométrica que deduce raza, opiniones políticas, afiliación sindical y otros datos sensibles. Ambos rigen desde el 02-02-2025. — [artificialintelligenceact.eu, art. 5](https://artificialintelligenceact.eu/article/5/)
- Digital Omnibus on AI: posterga las obligaciones de alto riesgo del Anexo III (incluye empleo y gestión de trabajadores) del 02-08-2026 al **02-12-2027**. Los sistemas del Anexo I pasan al 02-08-2028. Se publicó en el DOUE en julio de 2026. El Omnibus también agrega prohibiciones nuevas. — [Cuatrecasas](https://www.cuatrecasas.com/en/latam/intellectual-property/art/digital-omnibus-ai-has-been-published); [Orrick](https://www.orrick.com/ja-JP/Insights/2026/07/EU-AI-Act-Update-Digital-Omnibus-Finalizes-8-Compliance-Changes); [FPF](https://fpf.org/blog/the-ai-act-implementation-timeline-what-changes-under-the-ai-omnibus); [Gibson Dunn](https://www.gibsondunn.com/eu-ai-act-omnibus-agreement-postponed-high-risk-deadlines-and-other-key-changes/)

### Inferences
- El Anexo III, punto 4(b), de la Ley de IA de la UE incluye la IA para "monitor and evaluate the performance and behaviour" de trabajadores (conocimiento previo, **SIN VERIFICAR** en esta sesión). La detección de EPP y de conductas inseguras podría clasificarse como alto riesgo si se usa para evaluar a las personas. El diseño agregado, sin datos por persona y no disciplinario, reduce ese riesgo.
- GC-HUB no debe agregar detección de fatiga, estrés, emoción ni "atención" a partir del rostro o la voz. En la UE eso sería reconocimiento de emociones en el lugar de trabajo. La excepción "safety" es estrecha y ambigua. En Chile, además, se acercaría a datos biométricos o de salud (arts. 16 bis y 16 ter).
- Conviene seguir el proyecto chileno de IA. Es probable que tome categorías de riesgo similares a las de la UE (inaceptable, alto, limitado). No pude verificar el texto sustitutivo.

### Gaps
- No leí el texto vigente del proyecto chileno ni sus categorías de riesgo exactas.
- No verifiqué las prohibiciones nuevas que agregó el Omnibus.

---

## 5. Requisitos de BHP para proveedores (ciberseguridad, privacidad) y normas ISO 27001, 27701 y 42001

### Takeaway
BHP exige a sus proveedores, por sus "Minimum Requirements for Suppliers" y por las condiciones de sus órdenes de compra, una gestión de ciberseguridad y de datos personales según "good industry practice" y la ley de datos aplicable. BHP también tiene un equipo de riesgo cibernético de la cadena de suministro. No pude leer el texto completo vigente: bhp.com devolvió un error 403.

### Cited Findings
- Minimum Requirements for Suppliers (versión 2020): el proveedor declara que gestiona la ciberseguridad, la protección de datos y los datos personales "to good industry practice and in accordance with relevant data protection and data privacy laws". — [BHP, PDF 200304](https://www.bhp.com/-/media/documents/suppliers/200304_minimum-requirements-for-suppliers.pdf) (fragmento de búsqueda)
- La versión de 2021 tiene una sección "Cybersecurity and data" con obligaciones para el proveedor. No pude leer su contenido (403). — [BHP, PDF 211116](https://www.bhp.com/-/media/project/bhp1ip/bhp-com-en/documents/suppliers/211116_minimum-requirements-suppliers(2).pdf)
- Las condiciones estándar de las órdenes de compra de BHP definen "Data Privacy Laws" (protección de datos, privacidad y seguridad de la información) y "Company Personal Information". — [BHP, PO T&C](https://www.bhp.com/-/media/documents/suppliers/240000_english_bhpstandardpurchaseordertermsconditionsothers.pdf) (fragmento de búsqueda)
- El código de conducta de BHP (Our Code) exige a los proveedores de bienes y servicios no transables cumplir los Minimum Requirements. También tiene secciones sobre proteger la tecnología, los sistemas y los datos, y sobre la privacidad de la información personal. — [BHP, Value supplier relationships](https://www.bhp.com/about/our-code/work-with-integrity/value-supplier-relationships); [BHP, Safeguard our technology, systems and data](https://www.bhp.com/about/our-code/protect-our-company/safeguard-our-technology-systems-and-data); [BHP, personal information privacy](https://www.bhp.com/about/operating-ethically/code-of-conduct/sharing-information/personal-information-privacy)
- BHP tiene un rol de "Supply Chain Cyber Risk Management" para asegurar que sus proveedores "maintain cybersecurity postures aligned with BHP's standards". — [mining.com, oferta laboral](https://www.mining.com/jobs/190918648-specialist-cybersecurity-sccrm-|-gurgaon)
- BHP tiene un programa de divulgación responsable de vulnerabilidades. — [BHP, responsible disclosure](https://www.bhp.com/responsible-disclosure)

### Inferences
- Lo esperable en un proceso de evaluación de proveedores de BHP: un cuestionario de riesgo de terceros, evidencia de ISO/IEC 27001 o SOC 2 Tipo II, cláusulas de notificación de incidentes, derecho de auditoría, ubicación de los datos y subencargados, y un DPA. Todo esto es inferencia de la práctica de la industria. **SIN VERIFICAR** contra el texto vigente de BHP.
- Normas recomendadas: ISO/IEC 27001:2022 (SGSI; también cumple la expectativa de "SGSI" de un OIV de la Ley 21.663), ISO/IEC 27701 (extensión de privacidad, con roles de responsable y encargado) e ISO/IEC 42001:2023 (sistema de gestión de IA). Un modelo de cumplimiento certificado también es una atenuante según la Ley 21.719 (art. 51) y una vía de transferencia internacional (art. 27 c). No consulté iso.org en esta sesión.

### Gaps
- No pude leer el texto vigente de los Minimum Requirements for Suppliers ni el de "Our Requirements" de ciberseguridad (403 en bhp.com).
- No encontré requisitos públicos de BHP sobre IA para proveedores.

---

## 6. Buenas prácticas de analítica de video con preservación de privacidad, y seguridad de IA (OWASP, NIST)

### Takeaway
La ley chilena exige, de forma explícita o derivada, un conjunto de controles que coincide con las buenas prácticas: seudonimización y cifrado, minimización, limitación de la finalidad, DPIA, transparencia, supervisión humana y verificación regular de los controles. Para la IA, OWASP LLM Top 10 2025 y NIST AI RMF son las referencias de seguridad.

### Cited Findings
- La Ley 21.719 exige "seudonimización y el cifrado" y la verificación regular de los controles (art. 14 quinquies). Exige minimización ("proporcionalidad", art. 3 c), finalidad específica (art. 3 b), una DPIA (art. 15 ter) e información sobre las decisiones automatizadas (art. 14 ter l). — [DO 2024](https://www.diariooficial.interior.gob.cl/publicaciones/2024/12/13/44023/01/2583630.pdf)
- OWASP Top 10 for LLM Applications 2025: LLM01 Prompt Injection; LLM02 Sensitive Information Disclosure; LLM03 Supply Chain; LLM04 Data and Model Poisoning; LLM05 Improper Output Handling; LLM06 Excessive Agency; LLM07 System Prompt Leakage; LLM08 Vector and Embedding Weaknesses; LLM09 Misinformation; LLM10 Unbounded Consumption. — [OWASP GenAI](https://genai.owasp.org/llm-top-10/)

### Inferences (controles recomendados, para comparar con GC-HUB)
- **Anonimización en el origen**: difuminar rostros en el borde antes de transmitir. Ningún fotograma sin difuminar sale del borde. Las imágenes de entrenamiento y de reentrenamiento también se anonimizan. Los modelos no generan embeddings de identidad.
- **Minimización**: guardar metadatos de eventos (tipo, punto, hora, confianza), no video continuo. Guardar solo los clips de los hallazgos. No guardar IDs de persona. Los recuadros se dibujan en el clip, no se guardan como vectores de identidad.
- **Retención**: fijar plazos cortos y documentados para clips y evidencia, por ejemplo días o semanas. Los preservados por incidente tienen un plazo propio y una base documentada. Borrar automáticamente y registrar el borrado. La ley no fija un plazo: el plazo sale del principio de proporcionalidad y de la DPIA.
- **Exportación de evidencia**: requiere un permiso específico, un motivo obligatorio y una auditoría de solo inserción. Usar marcas de agua con el usuario y la fecha, y caducar los enlaces. Es el punto de mayor riesgo de fuga, porque convierte un dato agregado en un dato que circula.
- **Control de acceso**: mínimo privilegio, alcance por punto, registro de cada visualización de clips (no solo de las acciones) y revisión periódica de accesos.
- **Supervisión humana (art. 8 bis)**: ninguna alerta genera por sí sola una consecuencia sobre una persona. La decisión humana queda registrada con su motivo. La política "no disciplinario" queda en el RIOHS y en el contrato.
- **Transparencia**: señalética en las zonas, RIOHS, información a los sindicatos y al Comité Paritario, y un canal para ejercer los derechos (acceso, oposición). Avisar a los trabajadores que hay analítica automatizada (art. 14 ter l).
- **DPIA**: hacerla antes de producción y actualizarla con cada nueva detección. Incluir el riesgo de re-identificación de las imágenes difuminadas, el de error del modelo (falsos positivos) y el de desvío de finalidad hacia el uso disciplinario.
- **Incidentes**: un runbook que cubra el plazo de 3 h de la Ley 21.663 (si BHP es OIV), el reporte "sin dilaciones indebidas" a la Agencia de datos (desde el 15-10-2027) y el reporte del encargado al responsable (art. 15 bis).
- **Transferencia internacional**: preferir una región de Azure en Chile. Si no es posible, firmar un DPA con cláusulas equivalentes, documentar los subencargados (Microsoft) y obtener la autorización escrita de BHP.
- **Seguridad del modelo de visión** (OWASP LLM03 y LLM04, aplicables por analogía): procedencia y firma de los pesos del modelo, controles contra el envenenamiento de los datos de entrenamiento, pruebas adversariales (por ejemplo, parches que evaden la detección de EPP) y monitoreo de la deriva del modelo.
- **Funciones futuras con LLM**: validar la salida con un esquema (LLM05), no dar herramientas con permisos amplios (LLM06), no poner datos de trabajadores ni secretos en los prompts (LLM02 y LLM07), y fijar cuotas y timeouts (LLM10). Estas reglas coinciden con la sección 5.9 de AGENTS.md del proyecto.
- NIST AI RMF 1.0 (funciones Govern, Map, Measure y Manage) y su perfil de IA generativa NIST AI 600-1 sirven para estructurar la gestión de riesgos de la IA. Referencia de conocimiento previo; **SIN VERIFICAR** en esta sesión ([NIST AI RMF](https://www.nist.gov/itl/ai-risk-management-framework)). OWASP AI Exchange ([owaspai.org](https://owaspai.org)) cubre las amenazas a modelos de visión: evasión y envenenamiento. No lo consulté en esta sesión.

### Gaps
- No consulté guías de autoridades (EDPB Guidelines 3/2019 sobre video, ICO sobre monitoreo de trabajadores) ni textos de NIST, OWASP AI Exchange o ISO en esta sesión. Esas recomendaciones vienen de conocimiento previo y deben verificarse.
- No hay jurisprudencia chilena conocida sobre la analítica de video con IA en faenas.
