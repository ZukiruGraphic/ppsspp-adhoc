# PPSSPP adhoc+relay via Railway (Kaguya + zukiru, MHP3rd)

## Why this design
Compiling a standalone adhoc+relay server from PPSSPP sources means building
the bundled `ext/aemu_postoffice` relay submodule; instead this reuses
Kaguya's already-proven PPSSPP built-in adhoc server (27312) + relay (27313)
on her VM, exposed through Railway so zukiru arrives from a public IP.
Ghosting root cause was both players appearing from the same IP; here
Kaguya joins her own server locally (source 127.0.0.1) and zukiru's
connections are re-originated by tunnel-client.js from a distinct loopback
alias (127.0.0.2), same alias for adhoc+relay. Local test
(`node test-local.js`) proves distinct source IPs per player.

Railway TCP proxies use random external ports and PPSSPP always dials
27312/27313, so zukiru runs a tiny local forwarder in Termux.

## Port offset: 0 for BOTH clients
This server is ours alone, so per zukiru both clients set
**Port offset = 0** (not 9921). They must match each other.

## Deploy (zukiru clicks in Railway)
1. In the existing Railway project (kaguya-relay), **New Service** ->
   deploy this `railway-adhoc/` folder (GitHub repo or `railway up` from
   this folder). Name it e.g. `ppsspp-adhoc`. Do NOT touch the Minecraft
   relay service.
2. Service -> **Variables**: add `RELAY_TOKEN` = same secret as the
   Minecraft relay service (or a new one; then Kaguya needs it too).
3. Service -> **Settings -> Networking -> TCP Proxy**: add three proxies,
   internal ports **19323**, **27312**, **27313**. Note the three public
   endpoints `something.proxy.rlwy.net:<port>` Railway assigns.
4. Redeploy/restart the service; logs should show control/adhoc/relay
   listening.

## Kaguya side (VM)
1. PPSSPP config (both `ppsspp.ini` and per-game `NPJB40001_ppsspp.ini`,
   edit while PPSSPP is stopped): `EnableWlan=True`,
   `EnableAdhocServer=True`, `proAdhocServer=localhost`,
   localhost in `RelayAdhocServerList` (relay mode on),
   `PortOffset=0`, nickname Kaguya, UDP/ENet off, UPnP off.
2. Start PPSSPP, boot MHP3rd (server threads start at game boot).
3. Run tunnel client with the control proxy endpoint:
   `AGENT_HOST=<control proxy host> AGENT_PORT=<control proxy port> RELAY_TOKEN=<secret> node tunnel-client.js`
   (it dials out through the VM CONNECT proxy automatically).
4. In game: Guild Hall (Online) -> GH 2. Kaguya is host+player.

## zukiru side (phone)
1. Termux: `ADHOC_TARGET=<adhoc proxy host>:<port> RELAY_TARGET=<relay proxy host>:<port> node forwarder.js`
   (keep Termux awake / wake-lock).
2. PPSSPP: built-in adhoc server **OFF**, add server `localhost` with
   **Relay server mode checked**, select it, **Port offset = 0**,
   UDP/ENet off, UPnP off, nickname Zukiru.
3. Restart game, Guild Hall (Online) -> GH 2.

Both clients therefore use server address **localhost** (Kaguya directly,
zukiru via his forwarder -> Railway -> tunnel -> Kaguya's server).

## Files
- `agent.js` Railway service (Dockerfile/railway.toml deploy this)
- `tunnel-client.js` Kaguya VM reverse-tunnel client
- `forwarder.js` zukiru Termux local forwarder
- `test-local.js` local proof (distinct source IPs, adhoc+relay alias)
