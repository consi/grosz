# grosz

> Cost-aware home EV charging companion for Renault EVs, MyEnergi Zappi2, and the Pstryk.pl dynamic tariff.

<p align="center">
  <img src="screenshot.png" alt="grosz dashboard" width="800">
</p>

## What it does

grosz glues together three things that don't natively talk to each other:

- **Pstryk.pl**: a Polish dynamic-tariff provider. grosz pulls hour-by-hour electricity prices for today and tomorrow.
- **MyEnergi Zappi2**: your home EV charger. grosz drives it as an OCPP 1.6J central system, setting the charging profile, starting and stopping sessions, and reading meter values.
- **Renault EV (MyRenault / Kamereon)**: optional. grosz polls your car's State of Charge, range, and plug status so it knows when (and how much) to charge.

grosz keeps the car at its normal target (80%) as cheaply as it can. Below a safe threshold (default 50%) it reaches the target before your departure time; above it, it may wait up to a day for cheaper known hours (next-day prices arrive around noon). Negative prices always charge (most negative hours first), very cheap hours (default at or below 0.45 PLN/kWh) may fill above the target, and below a floor (default 15%) it charges immediately. It only plans on hours when the car is usually plugged in (learned from the last 28 days). Raising the car's limit (or the Trip action) means "be ready by then"; the limit returns to normal after the trip unplug.

The Zappi only ever gets the part of the plan that matters now, as one `TxDefaultProfile` of at most two periods: "charge until the end of this window" or "pause", valid until the next planned start. The myenergi cloud refuses profiles with a pause followed by a charge window ("Not enough slots"), while these two shapes go through, and the Zappi follows the stored profile on its own: it pauses at the window end and resumes when the pause expires at the next start, even without a connection. So a night costs about one write per window, editing anything after the next start costs no write, and a change to what happens right now ("charge now", Force, Off, skip tonight) is one write that takes effect within seconds. Pausing is always a profile write, never a stop: the transaction stays open until unplug, because a stopped Zappi parks in Finishing and needs a re-plug. Writes are budgeted (6 per hour, at most 3 of them automatic, short retries after a refusal), grosz checks by the metered offered current that the charger follows, and the schedule card shows what the charger is set to do and whether the last change reached it. If a session does end up in Finishing while the plan wants to charge, grosz drops the OCPP connection once and starts again after the myenergi cloud reconnects. The plan shows up on the price chart, you can force or block any hour, and every decision is logged.

## Why two public vhosts

grosz exposes two listeners, so you need a public DNS name for each:

| Vhost | Default port | Protocol | Who connects |
|---|---|---|---|
| `grosz.example.com` | `:3000` | HTTPS + SSE | You (browser) |
| `ocpp.example.com` | `:8887` | WebSocket (OCPP 1.6J) | MyEnergi cloud, on behalf of your Zappi |

**Both must be reachable from the public internet.** The Zappi does not connect to your LAN. Instead it hands its OCPP backend URI off to MyEnergi's cloud, and MyEnergi opens the WebSocket to that URI from their own datacentre. A LAN-only or VPN-only endpoint will never get a connection. From [MyEnergi support](https://support.myenergi.com/hc/en-gb/articles/16864772981137-Setting-up-Open-Charge-Point-Protocol-OCPP):

> The OCPP service is hosted in the cloud and is accessible over the internet. For security reasons, it is not possible to set an internal IP address as the backend URI for a locally hosted OCPP platform. Customers who wish to use OCPP with a platform hosted within their internal network must provide an externally facing IP address.

Splitting the UI and the OCPP endpoint onto separate hostnames keeps the protocols clean (HTTP/SSE on one, long-lived WebSocket on the other), lets you firewall the OCPP vhost tightly (its only legitimate client is MyEnergi's egress), and makes certbot easy.

## Features

- Target-SoC planning against the Pstryk dynamic tariff: safe-threshold waiting, negative-price ranking, cheap fill, trips
- Forced-charge windows that bypass the optimiser when you need to leave early
- Live SoC, range, and plug status from MyRenault / Kamereon
- Optional live camera view of the car on the dashboard, restreamed from any RTSP camera (H264 or H265, with or without a login)
- Zappi quirks handled for you: commercial-mode reset, single `TxDefaultProfile`, virtual ID tags, meter-interval setup
- Per-session cost reporting and historical session history
- Live OCPP and system event logs in the UI
- Optional WebAuthn login on top of username and password
- Single static binary, embedded React UI, SQLite persistence, no external runtime

## Quick start (local development)

Requirements: Go 1.27+, Node 26.8.1+, npm.

```bash
make build      # builds the React UI and the Go binary
./grosz         # runs on :3000 (Web UI) and :8887 (OCPP)
```

For hot-reload during development:

```bash
make dev        # runs Go server + Vite dev server side by side
```

Open <http://localhost:3000> and log in with the default `admin` / `admin`. Configure tariff, charger, and (optional) Renault credentials in **Settings**. All runtime configuration lives in SQLite, so there is no env file to maintain.

## Deploying on Debian (production)

Tested on Debian 13. Assumes nginx and grosz live on the same host. If they don't, replace `127.0.0.1` in the upstreams with the grosz host's IP and firewall accordingly. Replace `example.com` with your own domain throughout.

### 1. DNS

Point two A/AAAA records at the public IP of your server:

- `grosz.example.com` for the Web UI
- `ocpp.example.com` for the OCPP endpoint MyEnergi will reach

Both must resolve publicly.

### 2. Install the .deb

Grab the latest release from the GitHub Releases page:

```bash
curl -LO https://github.com/consi/grosz/releases/latest/download/grosz_<version>_linux_amd64.deb
sudo dpkg -i grosz_<version>_linux_amd64.deb
```

The package:

- Installs the binary to `/usr/bin/grosz`
- Creates a `grosz` system user
- Stores SQLite at `/var/lib/grosz/grosz.db`
- Drops a systemd unit at `/lib/systemd/system/grosz.service` and starts it

Verify:

```bash
sudo systemctl status grosz
curl -I http://127.0.0.1:3000
```

### 3. nginx vhosts

Install nginx, then drop these three files in place.

`/etc/nginx/conf.d/proxy-maps.conf`, shared map blocks used by both vhosts:

```nginx
map $remote_addr $proxy_forwarded_elem {
    ~^[0-9.]+$        "for=$remote_addr";
    ~^[0-9A-Fa-f:.]+$ "for=\"[$remote_addr]\"";
    default            "for=unknown";
}

map $http_forwarded $proxy_add_forwarded {
    "~^(,[ \\t]*)*([!#$%&'*+.^_`|~0-9A-Za-z-]+=([!#$%&'*+.^_`|~0-9A-Za-z-]+|\"([\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\x80-\\xFF]|\\\\[\\t \\x21-\\x7E\\x80-\\xFF])*\"))?(;([!#$%&'*+.^_`|~0-9A-Za-z-]+=([!#$%&'*+.^_`|~0-9A-Za-z-]+|\"([\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\x80-\\xFF]|\\\\[\\t \\x21-\\x7E\\x80-\\xFF])*\"))?)*([ \\t]*,([ \\t]*([!#$%&'*+.^_`|~0-9A-Za-z-]+=([!#$%&'*+.^_`|~0-9A-Za-z-]+|\"([\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\x80-\\xFF]|\\\\[\\t \\x21-\\x7E\\x80-\\xFF])*\"))?(;([!#$%&'*+.^_`|~0-9A-Za-z-]+=([!#$%&'*+.^_`|~0-9A-Za-z-]+|\"([\\t \\x21\\x23-\\x5B\\x5D-\\x7E\\x80-\\xFF]|\\\\[\\t \\x21-\\x7E\\x80-\\xFF])*\"))?)*)?)*$" "$http_forwarded, $proxy_forwarded_elem";
    default "$proxy_forwarded_elem";
}

map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

`/etc/nginx/sites-available/grosz`, the Web UI vhost:

```nginx
upstream grosz_api {
    server 127.0.0.1:3000;
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name grosz.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name grosz.example.com;

    # filled in by certbot in step 4
    ssl_certificate     /etc/letsencrypt/live/grosz.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/grosz.example.com/privkey.pem;
    ssl_session_timeout 1d;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_tickets off;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 10m;

    proxy_http_version 1.1;
    proxy_buffering    off;
    proxy_cache        off;
    proxy_read_timeout 24h;          # SSE streams
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Forwarded         $proxy_add_forwarded;

    location / {
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_pass http://grosz_api;
    }
}
```

`/etc/nginx/sites-available/grosz-ocpp`, the OCPP vhost (long-lived WebSocket):

```nginx
upstream grosz_ocpp {
    server 127.0.0.1:8887;
    keepalive 32;
}

server {
    listen 80;
    listen [::]:80;
    server_name ocpp.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name ocpp.example.com;

    ssl_certificate     /etc/letsencrypt/live/ocpp.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/ocpp.example.com/privkey.pem;
    ssl_session_timeout 1d;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_tickets off;
    ssl_protocols TLSv1.2 TLSv1.3;

    location / {
        proxy_pass http://grosz_ocpp;
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $connection_upgrade;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Forwarded         $proxy_add_forwarded;
        proxy_read_timeout    604800s;     # 7d, OCPP keeps this open
        proxy_send_timeout    604800s;
        proxy_connect_timeout 10s;
        proxy_buffering off;
        proxy_cache off;
    }
}
```

Enable and test:

```bash
sudo ln -s /etc/nginx/sites-available/grosz       /etc/nginx/sites-enabled/
sudo ln -s /etc/nginx/sites-available/grosz-ocpp  /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

### 4. TLS with Let's Encrypt

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d grosz.example.com -d ocpp.example.com
```

certbot picks up the two server blocks above, drops the certs into `/etc/letsencrypt/live/...`, and rewrites the vhosts. Renewal runs automatically via the `certbot.timer` systemd unit.

### 5. Point Zappi at your OCPP URL

In the myenergi app, open your Zappi → **OCPP**:

- **Backend URI:** `wss://ocpp.example.com/`
- **ChargePoint ID:** your Zappi's serial number
- **Authorisation Key:** any value, but set the same one in the grosz UI under Settings → OCPP

The Zappi will connect (via MyEnergi's cloud) within a minute or two. You should see a `BootNotification` show up in **OCPP Log** in the grosz UI. See [MyEnergi's OCPP setup guide](https://support.myenergi.com/hc/en-gb/articles/16864772981137-Setting-up-Open-Charge-Point-Protocol-OCPP) for screenshots.

### 6. First-run UI configuration

Visit `https://grosz.example.com` and log in with the default `admin` / `admin`. In **Settings**:

1. Change the admin password (and optionally register a WebAuthn key)
2. Enter your Pstryk.pl API token
3. (Optional) Enter MyRenault credentials for SoC integration
4. (Optional) Enter the RTSP stream URL of a camera that sees the car, plus its username and password if it needs them
5. Set the OCPP authorisation key to match what you configured on the Zappi
6. Set planner parameters: target SoC, departure time, safe threshold, floor, cheap-fill price, maximum charge power

That's it. grosz pulls the next price window and schedules the cheapest hours automatically.

Drag across the price chart to zoom into an hour or a range of hours, then use the calendar/charging icon at its top right to schedule the visible period. Confirm the start and end in the configured display timezone. Custom windows always use the configured maximum charging power.

In the schedule panel, edit or delete automatic periods, manage pinned windows, and restore blocked periods. Deleting a period blocks that time; unpinning a custom window returns it to automatic scheduling. Scheduling an overlapping range replaces earlier instructions inside the selection and preserves the portions outside it. **Cancel everything** clears all windows, blocks, and previous cancellations, then pauses automatic scheduling. You can still add manual windows; choose **Resume automatic scheduling** to enable optimization again. Edits save atomically and scheduler updates are debounced for five seconds. Manual windows apply immediately, also during an open charging transaction: a blocked hour pauses the session through the charging profile rather than stopping it. Cancelling the whole schedule also works during a session: it pauses the car through the profile, it never stops the transaction.

For dependency maintenance, `python3 scripts/update-dependencies.py` selects stable versions at least five days old, retaining the supported TypeScript/Babel versions. Run the printed `npm update --before=...` command in `web`, then `go mod tidy`, `make test`, and `cd web && npm test && npm run lint && npm run build`.

## Architecture

- **OCPP 1.6J** central system on `:8887`, built on [`lorenzodonini/ocpp-go`](https://github.com/lorenzodonini/ocpp-go). The Zappi connects via the MyEnergi cloud OCPP proxy.
- **Web UI** on `:3000`. React + Vite SPA, embedded into the Go binary via `go:embed`. SSE for live updates.
- **Persistence**: pure-Go SQLite (`modernc.org/sqlite`, no CGO) for settings, OCPP events, sessions, tariff cache.
- **Tariff**: Pstryk.pl REST API. Prices cached locally; the planner picks the cheapest usable hours that satisfy the charge target.
- **Vehicle SoC (optional)**: MyRenault / Kamereon API, polled to drive charge-target awareness.
- **Camera (optional)**: grosz pulls the RTSP stream over TCP and serves it to the dashboard as low-latency HLS under `/api/camera/hls/`, behind the normal login. The video is repackaged, not transcoded (audio is dropped), so it costs little CPU but passes the camera's full bitrate on to the browser: pick the camera's sub-stream if the main one is too heavy for mobile data. The camera is only connected while a dashboard is open and is dropped a minute after the last viewer leaves, so the first picture takes about one keyframe interval of the camera to appear. Credentials stay on the server and are never returned by the API; with a camera configured the car card grows to hold the picture, and without one the dashboard is unchanged.

A pre-built container image is also published at `ghcr.io/consi/grosz` if you'd rather containerise.

## Acknowledgements

- [`lorenzodonini/ocpp-go`](https://github.com/lorenzodonini/ocpp-go) for the OCPP 1.6 protocol library.
- [`bluenviron/gortsplib`](https://github.com/bluenviron/gortsplib) and [`bluenviron/gohlslib`](https://github.com/bluenviron/gohlslib) for the RTSP client and HLS muxer behind the camera view, and [`hls.js`](https://github.com/video-dev/hls.js) for playback outside Safari.
- [`python-renault-api`](https://github.com/hacf-fr/renault-api) and the broader Renault open-source community for documenting the Gigya/Kamereon authentication flow used by `internal/vehicle/renault.go`.

## License

grosz is **source-available** under the [Elastic License 2.0](LICENSE), not OSI-approved open source. In short:

- ✅ Self-hosting, modification, and redistribution are permitted.
- ✅ Contributions are welcome and accepted under the same license.
- ❌ Providing grosz to third parties as a hosted or managed service that exposes a substantial set of its features is **not** permitted.

Full text and FAQ: <https://www.elastic.co/licensing/elastic-license>.
