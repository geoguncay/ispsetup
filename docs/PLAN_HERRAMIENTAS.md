# Plan: menú Herramientas (calculadoras y simuladores para el ISP)

> Fecha: 2026-12-16 · Rama base: `main`
> Relacionado: `docs/PLAN_INSTALACION_SERVICIOS.md` (ráfaga de los planes) y los mapas de fibra y radio.

## 1. Objetivo

Un menú **Herramientas** en la barra lateral con calculadoras y simuladores que el técnico o el
administrador usan en el día a día, sin tener que salir del sistema ni usar hojas de cálculo sueltas.

Navegación: el sidebar tiene **un solo enlace** («Herramientas → Calculadoras y simuladores») a `/tools`,
una página de **tarjetas** agrupadas por tema (velocidad y planes, fibra y radio, MikroTik y
direccionamiento) con buscador. Las herramientas planificadas aparecen atenuadas como «Próximamente».
Cada herramienta tiene un enlace «← Herramientas» para volver. El catálogo vive en
`frontend/src/pages/tools/catalog.ts`: agregar una herramienta es sumar una entrada ahí y su ruta.

Reglas comunes:
- Funcionan **solo en el navegador** (no necesitan backend) salvo que se diga lo contrario.
- Recuerdan los últimos valores usados (`localStorage`) para no volver a escribirlos.
- Visibles para `admin` y `technician`, igual que Servicios y Mapas.
- Rutas bajo `/tools/...`, código en `frontend/src/pages/tools/`, con la lógica de cálculo separada
  de la vista (archivos `.ts` puros, fáciles de probar).

## 2. Fase 1 — implementada

### 2.1 Simulador de ráfaga (burst) · `/tools/burst`
El editor de planes ya muestra una vista previa estática de la ráfaga. La herramienta va más allá:
**simula segundo a segundo** cómo se comporta la cola de MikroTik frente a distintos usos del cliente.

- Datos: Rate (velocidad del plan), Burst Rate, Burst Threshold y Burst Time, en Mbps. Se pueden
  **cargar desde un plan existente** (descarga o subida) o escribir a mano. Botón «Sugerir»
  (2× rate, ½ rate, 16 s), igual que en el editor de planes.
- Perfil de uso del cliente: descarga continua, test de velocidad, navegación web (picos cortos),
  video por streaming (descarga por segmentos) y llamada / juego (consumo bajo constante).
- Algoritmo de RouterOS: el promedio se calcula sobre los últimos `burst-time` segundos, en 16
  sub-intervalos de `burst-time / 16`. Si el promedio es menor que el umbral se permite el Burst Rate;
  si no, el Rate.
- Gráfico: demanda del cliente, velocidad entregada, promedio móvil, umbral, Rate y Burst Rate, con
  las zonas de ráfaga sombreadas. Botón **Reproducir** que avanza el tiempo y muestra los valores del
  instante.
- Resumen: duración de la primera ráfaga (y la fórmula teórica), cuántas ráfagas hubo, datos
  transferidos con y sin ráfaga, y la ganancia en porcentaje.
- Avisos de configuración inválida (los mismos que el backend: Burst Rate > Rate, Threshold ≤ Rate).

### 2.2 Cálculo de splitter desbalanceado FTTx · `/tools/splitter`
Calcula la potencia en cada punto de una **cascada de splitters desbalanceados** (tap) en una red PON,
con un splitter balanceado (NAP / caja de distribución) en cada derivación.

- Parámetros de la red: potencia de salida de la OLT (dBm), longitud de onda (atenuación por km),
  pérdida por conector y por empalme, y la ventana del ONT (sensibilidad y saturación) con un margen
  de seguridad. Preajustes GPON clase B+ y C+.
- Etapas (se agregan y se quitan): distancia de fibra desde la etapa anterior, empalmes, conectores,
  relación del desbalanceado (1/99 … 50/50 o «terminal» sin desbalanceado), splitter balanceado en la
  derivación (sin, 1×2 … 1×64) y largo de la acometida (drop).
- Resultado por etapa: potencia de entrada, en la derivación, en el cliente (después de la NAP y la
  acometida) y la que sigue por el puerto pasante. Colores: verde dentro de rango con margen, ámbar
  sin margen o saturado, rojo bajo la sensibilidad.
- **Auto-ajustar**: elige para cada etapa el menor porcentaje de derivación que deja al cliente con
  la potencia mínima + margen, para alargar la cascada lo máximo posible.
- Resumen: clientes totales, peor y mejor potencia en cliente y cuántas etapas quedan fuera de rango.
- Tabla de pérdidas típicas de referencia (desbalanceados y balanceados PLC).

## 3. Fase 2 — implementada

### 3.1 Calculadora IPv4 / CGNAT · `/tools/ipv4`
- **Subredes**: acepta `IP/prefijo` o `IP máscara`. Muestra tipo (pública, RFC 1918, CGNAT RFC 6598…),
  red, máscara, wildcard, primer y último host, broadcast y hosts útiles (/31 y /32 según RFC 3021).
  Divide la red en subredes de un prefijo mayor (lista hasta 256).
- **CGNAT determinístico**: bloque público, bloque privado y clientes por IP pública (8 … 1024). Reparte
  los puertos 1024–65535 en partes iguales y calcula clientes atendidos, puertos por cliente y reglas.
  - **Búsqueda** en los dos sentidos: IP privada → IP pública y puertos; IP pública + puerto → cliente.
    Sirve para responder pedidos de autoridades sin guardar registros de NAT.
  - **Script RouterOS** con una cadena `srcnat` por IP pública (salto + TCP/UDP por cliente + regla para
    otros protocolos).

### 3.2 Generador de scripts MikroTik · `/tools/scripts`
Mismos formatos que usa el backend al sincronizar (`queue.py`, `pppoe.py`, `router_configuration.py`).
Se puede cargar un plan (velocidades y ráfaga). Copiar o descargar como `.rsc`.
- **Colas simples**: una por cliente (`IP [nombre]`), `max-limit` subida/descarga, ráfaga, `limit-at=0/0`,
  `priority=8/8` y cola padre opcional.
- **Perfil PPPoE**: pool, perfil con el `rate-limit` del plan (con ráfaga), DNS, `only-one` y usuarios.
  Las contraseñas de los usuarios **no se guardan** (solo quedan en memoria mientras la página está abierta).
- **PCQ por plan**: tipos PCQ con `pcq-rate` del plan, address-list, mangle y queue tree con tope opcional.
- **Suspensión**: address-list `suspendidos`, regla `drop` con el mismo comentario que el sistema
  (`ISPSETUP suspendidos`), excepción de DNS y redirección HTTP a una página de aviso opcional.

### 3.3 Convertidor de unidades · `/tools/units`
dBm ↔ mW ↔ W, dB ↔ relación y % de potencia que queda; kbps/Mbps/Gbps ↔ KB/s/MB/s; tiempo de descarga
según tamaño, plan y eficiencia; consumo mensual en GB ↔ promedio en Mbps.

## 4. Fase 3 — implementada

### 4.1 Presupuesto de enlace PtP · `/tools/ptp`
- Datos: frecuencia (preajustes 2,4 / 5,2 / 5,5 / 5,8 / 24 GHz), potencia TX, ancho de canal (10–80 MHz),
  MIMO 1×1 o 2×2, ganancia y pérdida de cable de cada extremo, otras pérdidas, margen exigido y límite
  de EIRP. Distancia a mano o calculada con las coordenadas de los dos extremos.
- Resultado: EIRP, pérdida en espacio libre, señal recibida, margen por MCS (sensibilidades típicas
  802.11n/ac ajustadas por ancho de canal), la mejor modulación que cumple el margen y la capacidad
  estimada (≈ 60 % de la tasa física).
- Fresnel: radio de la 1.ª zona en el punto del obstáculo, curvatura terrestre (k = 4/3), despeje en %
  (mínimo 60 %) y altura mínima de antenas para despejarlo. Perfil dibujado.
- Avisos: EIRP sobre el límite (con la potencia máxima permitida), señal que satura (> −35 dBm) y
  obstáculo en la zona de Fresnel o cortando la línea de vista.
- Reusa `pages/maps/geo/rfPhysics.ts` (FSPL, Fresnel, curvatura), las mismas fórmulas de los mapas.

### 4.2 Calculadora de sobreventa · `/tools/overbooking`
- Capacidad de salida (descarga y subida), simultaneidad en hora pico y relación objetivo 1:N, con una
  guía de relaciones habituales.
- Planes con velocidad y clientes; botón **Cargar clientes activos** que toma los planes y
  `active_clients` del sistema. Se pueden editar y agregar filas para simular.
- Resultado: relación real 1:N, total vendido, uso en hora pico, capacidad necesaria para el objetivo,
  velocidad de cada plan en hora pico con reparto justo (como PCQ) y cuántos clientes más caben por plan.

## 5. Fase 4 — implementada

### 5.1 Prorrateo y cambio de plan · `/tools/proration`
- **Cliente real**: buscar cliente y elegir plan. Usa `GET /clients/{id}/plan-change-preview` (la misma vista
  previa del diálogo de cambio de plan), que ahora también devuelve `old_plan_amount` (lo que paga hoy,
  con impuesto y precio pactado). Muestra periodo vigente, días, ajuste inmediato (cargo o crédito),
  mensualidad nueva y la fórmula con los números. Solo calcula; enlace al perfil del cliente.
- **Simulación**: día de corte, fecha del cambio y precios; y primera factura de un alta a mitad de
  periodo. Réplica en TypeScript de `billing_cycle.py` (verificada contra el backend con las mismas fechas,
  incluidos 31 en febrero y el cambio el mismo día de corte).

### 5.2 Diagnóstico remoto · `/tools/diagnostics`
Backend nuevo: `app/services/router/diagnostics.py` y `app/api/diagnostics_api.py`
(`/api/diagnostics/routers/{id}/…`, admin y técnico). Solo lectura; cada ejecución se audita como
`RUN_ROUTER_DIAGNOSTIC` (herramienta y destino).
- **Ping** (hasta 20 paquetes): pérdida, mín/prom/máx, variación y cada respuesta.
- **Traceroute** (hasta 30 saltos): pérdida y tiempos por salto.
- **Torch** (hasta 10 s) en una interfaz, con filtro opcional por IP: tráfico por segundo y flujos con más
  tráfico.
- **Estado de IP**: ARP, lease DHCP, sesión PPPoE, cola simple con su velocidad actual y address-lists
  (resalta las de suspensión).
- Validación de direcciones e interfaces en el backend (no se manda texto arbitrario al router) y límites
  de cantidad y duración. Tests: `tests/test_router_diagnostics.py`.
- Pendiente: prueba de ancho de banda (`/tool/bandwidth-test`), que satura el enlace y necesita un
  servidor btest; y abrir el diagnóstico desde el perfil del cliente con su router e IP.

### 5.3 Perfil de terreno y Fresnel · `/tools/terrain`
La herramienta del panel del mapa como página propia.
- Extremos: buscar routers, APs, balanceadores o clientes del mapa; elegir un enlace de radio del mapa
  (PtP o AP, trae la frecuencia del AP); o escribir coordenadas y altura de antena.
- Elevación real por `/map/elevation` (Open-Meteo con caché), 120 muestras. Terreno + curvatura (k = 4/3),
  línea de vista, 1.ª zona de Fresnel y 60 %, punto más crítico, azimut e inclinación de cada extremo y
  la altura mínima de antenas (iguales) para despejar el 60 %.
- Botón **Calcular presupuesto PtP**: abre `/tools/ptp` con distancia, alturas, obstáculo y coordenadas.

### 5.4 Simulador de colas PCQ · `/tools/pcq`
Cola padre (max-limit) con una cola hija PCQ por plan o grupo. Modelo en `pcq/pcq.ts`:
1. cada cola recibe su `limit-at` (en proporción si suman más que la padre);
2. el sobrante va por `priority` (1 antes que 8), en partes iguales entre colas de la misma prioridad;
3. ninguna pasa su `max-limit`;
4. PCQ reparte en partes iguales entre los clientes activos, sin pasar el `pcq-rate`.
- Tabla editable (activos, pcq-rate, demanda por cliente, limit-at, max-limit, prioridad) con lo que recibe
  cada cola y cada cliente, y qué lo limita (plan, tope de la cola o cola padre llena).
- **Cargar planes del sistema**: una cola por plan con clientes activos × % de concurrencia, en descarga o subida.
- Curva de velocidad por cliente según cuántos estén activos, con el punto desde el que ya no llegan a su plan.
- Script RouterOS del árbol (queue type PCQ, mangle por address-list y queue tree), copiable o `.rsc`.
- Es un promedio: HTB real reparte el sobrante por «quantum» y en ráfagas cortas.

### 5.5 Test de velocidad · `/tools/speedtest`
Del navegador al servidor del sistema (no a Internet): sirve para medir el servicio de un cliente abriendo
el panel desde un equipo en su red.
- Backend `app/api/speedtest.py`: `GET /speedtest/ping` (público, solo devuelve la IP con la que llega),
  `GET /speedtest/download?bytes=` (hasta 50 MB, datos aleatorios sin comprimir, `X-Accel-Buffering: no`)
  y `POST /speedtest/upload` (hasta 32 MB, descarta los datos y cuenta los bytes). Descarga y subida piden
  sesión. nginx tiene un bloque propio `/api/speedtest/` sin búfer ni gzip. Tests: `tests/test_speedtest.py`.
- Frontend: 10 pings (mediana y jitter, sin contar el primero), descarga y subida con 1–8 conexiones en
  paralelo durante 5–20 s; pedidos que crecen de 1 MB a 25 MB (16 MB al subir) si el enlace es rápido.
  No cuenta el arranque (20 % de la fase, máx. 2 s). Velocímetro logarítmico hasta 1 Gbps.
- Compara con un plan (% de bajada y subida) y guarda las últimas 15 pruebas en el navegador.
- En desarrollo (proxy de Vite) la IP mostrada es la interna de Docker; detrás de nginx es la real.

## 6. Recomendaciones para las siguientes fases

Ordenadas por utilidad para un ISP WISP/FTTH y por esfuerzo.

| # | Herramienta | Qué resuelve | Backend | Esfuerzo |
|---|---|---|---|---|
| 1 | **Presupuesto de enlace PtP (radio)** ✅ fase 3 | Pérdida en espacio libre, zona de Fresnel (60 %), EIRP, señal recibida esperada y margen de desvanecimiento según frecuencia, distancia, potencia, ganancia de antenas y sensibilidad por MCS. Reusar los datos de enlaces de los mapas de radio. | No | Medio |
| 2 | **Calculadora de sobresuscripción (overbooking)** ✅ fase 3 | Con la capacidad de salida (WAN) y los clientes por plan, calcula la relación de sobreventa real, la velocidad garantizada en hora pico y cuántos clientes más caben. Puede leer los clientes activos por plan del sistema. | Lectura | Bajo |
| 3 | **Calculadora IPv4 / CGNAT** ✅ fase 2 | Subredes (CIDR, máscara, rango, broadcast, hosts), división en subredes y dimensionamiento de CGNAT: puertos por cliente ↔ clientes por IP pública, con el script de `netmap`/`src-nat` para MikroTik. | No | Bajo |
| 4 | **Generador de scripts MikroTik** ✅ fase 2 | Genera los comandos de RouterOS para colas simples, perfiles PPPoE, PCQ o address-lists a partir de un plan o de valores manuales, listos para copiar. Útil para soporte y para routers que no gestiona el sistema. | No | Bajo |
| 5 | **Diagnóstico remoto** ✅ fase 4 | Ping, traceroute, Torch y prueba de ancho de banda ejecutados **desde un router MikroTik** gestionado hacia la IP de un cliente o un destino. Es la que más ahorra tiempo en soporte. | Sí (API RouterOS) | Alto |
| 6 | **Convertidor de unidades RF/ópticas** ✅ fase 2 | dBm ↔ mW, dB ↔ relación, Mbps ↔ MB/s, tiempo de descarga de un archivo según el plan y consumo mensual estimado en GB. | No | Muy bajo |
| 7 | **Simulador de colas PCQ / compartidas** ✅ fase 4 | Cómo se reparte una cola padre entre N clientes activos con PCQ (rate, limit-at, max-limit, prioridad), para explicar por qué un cliente no llega a su plan en hora pico. Complementa al simulador de ráfaga. | No | Medio |
| 8 | **Calculadora de prorrateo y cambio de plan** ✅ fase 4 | Muestra el cálculo que hará el sistema al cambiar de plan a mitad de periodo o dar de alta un cliente, para explicárselo al cliente antes de hacerlo. Reusar `billing_cycle`. | Lectura | Bajo |

Mejoras sobre las herramientas de la fase 1:
- **Splitter**: tabla de pérdidas editable (o tomada del inventario por modelo de splitter), exportar
  el cálculo a PDF, y **guardar la cascada sobre una ruta del mapa de fibra** para que cada NAP del
  mapa muestre su potencia esperada y se compare con la lectura real del ONT.
- **Ráfaga**: comparar dos configuraciones lado a lado y botón «Aplicar a un plan» que abra el editor
  del plan con los valores.

## 7. Orden sugerido

1. Fase 1 (hecha): menú, simulador de ráfaga y splitter desbalanceado.
2. Fase 2 (hecha): convertidor de unidades, calculadora IPv4/CGNAT y generador de scripts.
3. Fase 3 (hecha): presupuesto de enlace PtP y sobreventa.
4. Fase 4 (hecha): prorrateo, diagnóstico remoto y perfil de terreno.
5. Simulador de colas PCQ (hecho): ya no quedan tarjetas «Próximamente».

Pendientes:
- Fase 3: abrir el presupuesto PtP desde un enlace del mapa de radio (con sus coordenadas, alturas y
  el perfil real del terreno), y guardar la capacidad WAN por router para que la sobreventa se calcule
  sola en el dashboard.
- Fase 2: en el CGNAT, guardar la configuración por router para que la búsqueda inversa se
haga desde el perfil del cliente, y botón «Aplicar al router» para los scripts (hoy solo se copian).
