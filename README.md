# BREACH / TRANSFER

Run `npm ci && npm run build && npm start` with Node 22.12 or newer. The release serves the app and WebSocket signaling on port 8080. Open the printed address, scan the QR code, share the link, or enter the 6-character pairing code and match the confirmation code. Either device can choose single or multiple files (up to 100 MB per file / 300 MB batch default), remove/add files before throwing, queue files while waiting, or request/offer the empty entity. Transfers stream chunk-by-chunk over WebRTC with individual SHA-256 verification and mid-stream resume on transient interrupts; successful delivery empties the entity while preserving downloadable receipts (`Download` / `Download all`).

## Connecting real devices globally

- Use a trusted HTTPS origin for camera/motion controls and secure signaling (`WSS`). Set `TLS_CERT` and `TLS_KEY` directly, or terminate TLS at a reverse proxy/tunnel that forwards `/socket` WebSocket upgrades and set `PUBLIC_ORIGIN` to the public `https://` address (see `.env.example` and `deploy/fly.toml`).
- STUN discovers direct peer-to-peer routes across NATs; an authenticated TURN relay (`TURN_URLS` + `TURN_SECRET` with UDP, TCP, and `turns:` TLS on port 443) is required when both devices sit behind symmetric NAT, carrier-grade NAT (mobile data), or restrictive firewalls.
- Local/VM deployment: `deploy/docker-compose.yml` runs BREACH with companion coturn (`brew install coturn` locally or Debian coturn inside Docker). For cross-network relay via a public VM/VPS, run coturn using `deploy/coturn.conf` (UDP/TCP 3478, TLS 443, UDP 49160–49259) and point `TURN_URLS` + `TURN_SECRET` at it. Set `LOCAL_TURN=0` on PaaS hosts without exposed UDP relay ports. Set `TRUST_PROXY=1` behind a trusted reverse proxy so WebSocket rate limiting tracks real client IPs.
- If signaling is hosted separately, set `SIGNAL_URL` (`wss://...`) and set `ALLOWED_ORIGINS` on the relay to the exact comma-separated app origins allowed to connect.
- Files remain in browser memory with zero permanent server storage. `MAX_FILE_BYTES` (default 104857600) and `MAX_BATCH_BYTES` (default 314572800) are configurable via server environment variables.

## Verification

`npm test` runs protocol, gesture and integrity checks. After building, `npm run test:browser` runs the production server with a disposable HTTPS certificate and tests independent Chrome sessions. Install coturn and OpenSSL for this test. Set `QA_FORCE_RELAY=1` to restrict ICE to TURN. The gesture test supplies landmark samples to the running tracker. Camera calibration with an actual hand and native-device download/share behavior require hardware.
