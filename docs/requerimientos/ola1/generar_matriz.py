"""Genera matriz_trazabilidad.csv desde las tablas de los archivos .md.
Uso: python3 generar_matriz.py [carpeta]
"""
import csv, re, sys, glob, os
D = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
GRUPO = {'ALC':'Alcance','DET':'Detección','PUB':'Publicación','VIS':'Torre de Control y reportes','HW':'Punto de monitoreo',
 'ARQ':'Arquitectura','DAT':'Datos','INT':'Integraciones','PRI':'Privacidad','SEG':'Ciberseguridad','IA':'IA',
 'OPS':'Operación y soporte','CAL':'Calidad','HSS':'HSS en terreno','KPI':'Indicadores','ACE':'Aceptación',
 'ENT':'Entregables','TBD':'Por definir','DIF':'Diferencias'}
def origen(src):
    s, k = 'SoW' in src or re.search(r'\bp\.\d', src), 'KOM' in src or 'L.' in src
    return 'SoW+KOM' if s and k else ('KOM' if k else 'SoW')
out = []
for f in sorted(glob.glob(os.path.join(D, '[01]*.md'))):
    for line in open(f, encoding='utf-8'):
        m = re.match(r'^\|\s*([A-Z]{2,3})-(\d{2})\s*\|(.*)\|\s*$', line)
        if not m: continue
        p, n = m.group(1), m.group(2); c = [x.strip() for x in m.group(3).split('|')]
        rid = f'{p}-{n}'
        if p == 'DIF': req = f'{c[0]}. SoW: {c[1]} KOM: {c[2]} Acción: {c[3]}'; src, org, est = 'Ver archivo 10', 'SoW vs KOM', 'Abierto'
        elif len(c) == 4: req, org, src, est = c
        elif p == 'ALC': req, src = c; org, est = 'SoW', 'Exclusión'
        elif p == 'KPI': req = f'{c[0]}. Meta: {c[2]}. Fórmula: {c[1]}. Frecuencia: {c[3]}.'; src, est = c[4], c[5]; org = 'SoW'
        elif p == 'ENT' and len(c) == 3: req = f'{c[0]} (fecha KOM: {c[1]})'; src = c[2]; org = origen(src); est = 'Definido'
        elif p == 'ENT': req, src = c; org = origen(src); est = 'Definido'
        elif p == 'TBD': req = f'{c[0]}: {c[1]} Decide: {c[2]}. Plazo: {c[3]}. Afecta: {c[4]}.'; src, org, est = 'Ver archivo 10', '—', 'Abierto'
        elif p == 'DIF': req = f'{c[0]}. SoW: {c[1]} KOM: {c[2]} Acción: {c[3]}'; src, org, est = 'Ver archivo 10', 'SoW vs KOM', 'Abierto'
        else: print('?', rid, c); continue
        out.append([rid, GRUPO[p], req.replace('**',''), org, src, est, os.path.basename(f)])
with open(os.path.join(D, 'matriz_trazabilidad.csv'), 'w', newline='', encoding='utf-8') as o:
    w = csv.writer(o); w.writerow(['id','grupo','requerimiento','origen','fuente','estado','archivo']); w.writerows(out)
from collections import Counter
print(len(out)); print(Counter(r[5].split(' (')[0] for r in out))
