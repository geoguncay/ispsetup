"""Claves de Redis compartidas entre el colector NetFlow y el sondeo de tráfico."""

# El colector la renueva en cada volcado con flujos de ese router; el sondeo la lee para el
# latido (`router_poll_ticks.flow_ok`). TTL > intervalo de volcado (5 s) con margen.
NETFLOW_SEEN_KEY = "netflow:seen:{router_id}"
NETFLOW_SEEN_TTL_SECONDS = 30
