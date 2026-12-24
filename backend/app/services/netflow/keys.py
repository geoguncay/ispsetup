"""Claves de Redis compartidas entre el colector NetFlow y el sondeo de tráfico."""

# El colector la renueva en cada volcado con flujos de ese router; el sondeo la lee para el
# latido (`router_poll_ticks.flow_ok`). TTL > intervalo de volcado (5 s) con margen.
NETFLOW_SEEN_KEY = "netflow:seen:{router_id}"
NETFLOW_SEEN_TTL_SECONDS = 30

# Sesiones PPPoE activas de un router: {ip: client_id}. Las escribe el sondeo (que lee
# /ppp/active) y las lee el colector NetFlow para atribuir flujos a clientes PPPoE, cuya IP
# cambia con cada sesión. TTL corto: si el sondeo deja de renovarla, las sesiones caducan.
PPP_SESSIONS_KEY = "router:ppp_sessions:{router_id}"
PPP_SESSIONS_TTL_SECONDS = 30

# DHCP/neighbor identity cache written by the API poller and read by NetFlow.
IP_DEVICE_MACS_KEY = "router:ip_device_macs:{router_id}"
IP_DEVICE_MACS_TTL_SECONDS = 30
IP_DEVICE_NAMES_KEY = "router:ip_device_names:{router_id}"
