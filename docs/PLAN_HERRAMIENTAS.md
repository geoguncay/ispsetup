# Plan: menú Herramientas (calculadoras y simuladores para el ISP)

> Fecha: 2026-12-16 · Rama base: `main`
> Relacionado: `docs/PLAN_INSTALACION_SERVICIOS.md` (ráfaga de los planes) y los mapas de fibra y radio.

## 1. Objetivo

Un menú **Herramientas** en la barra lateral con calculadoras y simuladores que el técnico o el
administrador usan en el día a día, sin tener que salir del sistema ni usar hojas de cálculo sueltas.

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

## 3. Recomendaciones para las siguientes fases

Ordenadas por utilidad para un ISP WISP/FTTH y por esfuerzo.

| # | Herramienta | Qué resuelve | Backend | Esfuerzo |
|---|---|---|---|---|
| 1 | **Presupuesto de enlace PtP (radio)** | Pérdida en espacio libre, zona de Fresnel (60 %), EIRP, señal recibida esperada y margen de desvanecimiento según frecuencia, distancia, potencia, ganancia de antenas y sensibilidad por MCS. Reusar los datos de enlaces de los mapas de radio. | No | Medio |
| 2 | **Calculadora de sobresuscripción (overbooking)** | Con la capacidad de salida (WAN) y los clientes por plan, calcula la relación de sobreventa real, la velocidad garantizada en hora pico y cuántos clientes más caben. Puede leer los clientes activos por plan del sistema. | Lectura | Bajo |
| 3 | **Calculadora IPv4 / CGNAT** | Subredes (CIDR, máscara, rango, broadcast, hosts), división en subredes y dimensionamiento de CGNAT: puertos por cliente ↔ clientes por IP pública, con el script de `netmap`/`src-nat` para MikroTik. | No | Bajo |
| 4 | **Generador de scripts MikroTik** | Genera los comandos de RouterOS para colas simples, perfiles PPPoE, PCQ o address-lists a partir de un plan o de valores manuales, listos para copiar. Útil para soporte y para routers que no gestiona el sistema. | No | Bajo |
| 5 | **Diagnóstico remoto** | Ping, traceroute, Torch y prueba de ancho de banda ejecutados **desde un router MikroTik** gestionado hacia la IP de un cliente o un destino. Es la que más ahorra tiempo en soporte. | Sí (API RouterOS) | Alto |
| 6 | **Convertidor de unidades RF/ópticas** | dBm ↔ mW, dB ↔ relación, Mbps ↔ MB/s, tiempo de descarga de un archivo según el plan y consumo mensual estimado en GB. | No | Muy bajo |
| 7 | **Simulador de colas PCQ / compartidas** | Cómo se reparte una cola padre entre N clientes activos con PCQ (rate, limit-at, max-limit, prioridad), para explicar por qué un cliente no llega a su plan en hora pico. Complementa al simulador de ráfaga. | No | Medio |
| 8 | **Calculadora de prorrateo y cambio de plan** | Muestra el cálculo que hará el sistema al cambiar de plan a mitad de periodo o dar de alta un cliente, para explicárselo al cliente antes de hacerlo. Reusar `billing_cycle`. | Lectura | Bajo |

Mejoras sobre las herramientas de la fase 1:
- **Splitter**: tabla de pérdidas editable (o tomada del inventario por modelo de splitter), exportar
  el cálculo a PDF, y **guardar la cascada sobre una ruta del mapa de fibra** para que cada NAP del
  mapa muestre su potencia esperada y se compare con la lectura real del ONT.
- **Ráfaga**: comparar dos configuraciones lado a lado y botón «Aplicar a un plan» que abra el editor
  del plan con los valores.

## 4. Orden sugerido

1. Fase 1 (hecha): menú, simulador de ráfaga y splitter desbalanceado.
2. Convertidor de unidades, calculadora IPv4/CGNAT y generador de scripts (rápidas, sin backend).
3. Presupuesto de enlace PtP y sobresuscripción.
4. Diagnóstico remoto (requiere endpoints nuevos y permisos por rol).
