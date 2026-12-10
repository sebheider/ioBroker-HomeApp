![Logo](admin/homeapp.png)

# ioBroker HomeApp

ioBroker HomeApp is an integrated smart-home app delivered as an **ioBroker.web extension**. Its interface, API and integrations run inside the web adapter: the browser uses the normal ioBroker web login, and HomeApp reads, subscribes and writes the ioBroker states directly through the web adapter. There is no separate server, HTTP port, Docker container or ioBroker login to configure.

HomeApp started out as a standalone smart-home app with its own server and was migrated to run as an extension of the ioBroker web adapter. It keeps its integrated backend for device control, discovery, history, alerts, cameras, weather, Spotify, printers, lawn mower, kiosk sensors and external modules. All integrations besides ioBroker itself are optional.

## Features

- Responsive overview, rooms, lights, climate, energy and custom dashboards
- Live datapoint updates, scenes, device discovery, history charts and state-permission checks
- German and English interface, chosen per device
- Optional Surveillance Station cameras and motion pop-ups
- Optional weather forecast and radar, waste collection calendar (address or uploaded ICS file, entries assigned to the bins), ventilation advice and Pushover
- Optional OctoPrint/Bambu Lab and Spotify Connect pages
- Manufacturer-independent lawn mower, PV system, heat pump, air conditioner and weather station – fed by any ioBroker adapter, discovered automatically for known adapters
- Kiosk display controls and the Raspberry Pi sensor agent
- Installable external modules, themes, animations and kiosk layout
- Demo mode with a simulated sample installation as an optional preview

The UI is served at `http(s)://<ioBroker-host>:<web-port>/homeapp/`. A wall tablet or kiosk can be any device with a browser; ioBroker stays on its normal host. A Raspberry Pi is optional and is only needed for the separate sensor/display-control agent.

## Install

Requirements: js-controller 6.0.11+, Admin 7+, web 9.5.0+. HomeApp only runs as an extension of the web adapter.

1. Install and start the ioBroker **web** adapter (9.5.0 or newer). This extension targets `web.0` by default.
2. Add the HomeApp repository so that Admin lists the adapter and shows its updates. In Admin open **System settings → Repositories**, add a repository named `homeapp` with the URL below, mark it **active** and save. Then install **ioBroker HomeApp** from **Adapters**. Or on the ioBroker host:

   ```bash
   iobroker repo addset homeapp https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
   iobroker update
   iobroker add homeapp
   ```

   Without the repository, install from GitHub in Admin (expert mode → **Adapters** → GitHub icon → **Custom** → `https://github.com/sebheider/ioBroker.homeapp`, exactly in this spelling; the interface is built on the host), or install the npm package with the built interface: `iobroker url iobroker.homeapp` and `iobroker add homeapp` on the ioBroker host, or the address `https://registry.npmjs.org/iobroker.homeapp/-/iobroker.homeapp-<version>.tgz` in the same Admin dialog. Every GitHub release also carries this package as `iobroker.homeapp-<version>.tgz` for hosts without internet access. The release's "Source code" archives cannot be installed (no built interface). Such an installation is not offered updates; adding the repository later fixes that.

3. In the instance settings, set **Web adapter instance** to the web instance serving the page (default `web.0`) and save; web loads the extension without a restart. The extension is mounted at `/homeapp/`.
4. Open the URL above (sign in at web if it requires authentication). On first start the **setup assistant** asks which systems you have and guides you in a logical order through connection, device discovery, rooms, device assignment, scenes and the chosen features (PV system, weather, cameras, 3D printer, Spotify, Pushover …); it can be restarted any time under **Settings → General & app**. Every settings section explains its purpose, kind, prerequisites and what builds on it. To look around with sample data first, switch **Settings → Connections & access → Data source** to **Demo (sample data)**.

Devices are switched with the rights of the user logged in at the web adapter; if web runs without authentication, web's **Default user** applies. **Settings → Connections & access → Check write permissions** lists controlled datapoints this user may not write and offers a fix script for the javascript adapter. Operating is open to every logged-in user; the settings, the custom start page, modules and the device discovery may only be changed by ioBroker administrators (user `admin` or group "administrator").

The user guide with setup, permissions, languages, kiosk, security and troubleshooting notes is available in [English](docs/en/README.md) and [German](docs/de/README.md). Short help is also shown on the **Help** tab of the instance settings and in the app under **Settings → Help**.

Installed as `homeapp-gui` before? See [Switching from `homeapp-gui`](docs/en/README.md#switching-from-homeapp-gui).

The instance data folder (`iobroker-data/homeapp.<n>`) stores the app settings, history and installed modules. Use the web adapter's HTTPS and access-control settings for browser access; the app API and webhook tokens are served under the adapter path.

## Data sources and required adapters

HomeApp takes all device data from ioBroker – it does not talk to the devices itself. A lawn mower, PV system, heat pump, air conditioner or weather station therefore only appears once the manufacturer's ioBroker adapter is installed and running. The automatic discovery knows these adapters (declarative integration profiles in `server/src/integrations/profiles`, plus built-in discovery for Hue and Homematic):

| Area | Manufacturer | ioBroker adapter |
| --- | --- | --- |
| Lawn mower | Segway Navimow | `navimow` |
| PV system | E3/DC | `e3dc-rscp` |
| Heat pump, air conditioner | Daikin | `daikin-cloud` |
| Weather station | WeatherMan (MQTT) | `mqtt` |
| Lights | Philips Hue | `hue` |
| Heating, blinds, switches, sensors | Homematic / HomematicIP | `hm-rpc` |

The discovery goes by the ioBroker standard roles first, for every adapter; the profiles only reserve their composite devices (mower, PV system, heat pump …) and the Hue/Homematic code only adds what the roles do not describe. Devices of other adapters are therefore found through the standard roles (including air conditioners and local weather stations) or assigned by hand; own integration profiles can be placed in `iobroker-data/homeapp.<n>/profiles`. The app shows the state of these adapters under **Settings → Help → Data sources & adapters** and names the adapter instance a page or device takes its data from. Online weather, Spotify, 3D printers, Surveillance Station cameras, waste calendars, Pushover and the kiosk sensors are connected directly, without an ioBroker adapter – the setup assistant, every settings section and the help say which functions need an adapter and which run by themselves. Details: [Data sources and adapters](docs/en/README.md#data-sources-and-adapters) ([Deutsch](docs/de/README.md#datenquellen-und-adapter)).

## Languages

The interface is available in German and English. Each device chooses its language under **Settings → Display & controls → Interface language** (Automatic, Deutsch, English); the default for all devices without a choice of their own is set under **Settings → General & app → Default language** (“Automatic” = browser language). Server messages arrive in the language of each browser. Push notifications (Pushover) and other texts without a browser use the app's default language, or the ioBroker system language while it is set to “Automatic”. Log messages are in English.

All texts live in central catalogs at the repository root, keyed semantically (e.g. `settings.connection.dataSource`, placeholders as `{name}`):

- `i18n/<language>/frontend.json` – the interface (bundled into the client build)
- `i18n/<language>/server.json` – server messages, optionally split into area files `server.<area>.json` (a key may appear in only one of them)

To add a language, copy `i18n/en` to `i18n/<code>` and translate the values (keep keys and placeholders, files stay sorted by key), then register the code in `client/src/lib/locales/index.ts` (native name and Intl locale) and in `server/src/i18n/index.js` (`LOCALES` and `INTL_TAGS`). The tests check that all catalogs have the same keys and placeholders.

## Updates

Each release is published on npm as `iobroker.homeapp` and listed in the HomeApp repository file above. With the repository active, Admin shows new versions on **Adapters** together with their release notes; update there or with `iobroker upgrade homeapp`. Settings, history and modules are kept.

Automatic updates use js-controller's auto-upgrade, which only reads the **first** active repository – see [Automatic updates](docs/en/README.md#automatic-updates) in the user guide.

## Development

Requirements: Node.js 20.19+ (20.x) or 22.12+; Python 3 for the kiosk agent tests.

```bash
npm install     # adapter dependencies, client dependencies and client build
npm test
npm run build   # production build of the client (client/dist)
```

`npm test` runs the server tests (`server/test`), the client tests (`client/test`), the kiosk agent tests (`kiosk-agent/tests`) and the release tooling tests (`scripts/test`); the server and client tests also check the language catalogs. The `server/` folder has no dependencies of its own; it uses those of the adapter package at the repository root.

For frontend work without an ioBroker installation, start the development server and Vite in two terminals:

```bash
node scripts/dev-server.mjs        # API and WebSocket below /homeapp on http://localhost:8099, demo mode
npm --prefix client run dev        # Vite on http://localhost:5173/homeapp/, proxies /homeapp/api and /homeapp/ws to :8099
```

The development server mounts the same express app as the web extension, always shows the demo installation and keeps its data in `./data` (change with `--port` and `--data`); it is not part of the adapter package. Live ioBroker data is only available when HomeApp runs inside the web adapter.

The frontend is built with base path `/homeapp/`, which matches the ioBroker web-extension route. The production build must use `npm run build` at the repository root so asset and API URLs target the adapter mount.

### Versioning and releases

The version is the same in `package.json`, `package-lock.json`, `client/package.json`, `client/package-lock.json`, `server/package.json` and `io-package.json`; `npm run check:version` verifies this together with `CHANGELOG.md` and the io-package news. Changes go under `## [Unreleased]` at the top of `CHANGELOG.md`. To release them:

```bash
npm run release -- patch    # or minor, major, an explicit version like 1.2.0-beta.1; add --dry-run to preview
git push origin main v1.0.1 # the command prints the exact line
```

`npm run release` turns `[Unreleased]` into `## [x.y.z] – date`, sets the version in all files, adds the English io-package news, commits and creates the tag `vx.y.z`. The pushed tag starts the release workflow, which publishes the package on npm, creates the GitHub release with the changelog section and attaches `homeapp-repository.json` (the ioBroker repository file for update checks). Publishing needs either an `NPM_TOKEN` secret or npm trusted publishing for this repository and `release.yml`. Versions with a prerelease part go to the npm tag `next` and are not offered as updates.

## Project layout

- `client/` — React/TypeScript interface
- `server/` — server part of the web extension: API, ioBroker access through web's adapter object and integrations (ES modules, no dependencies of its own); `server/src/integrations/` holds the integration profiles of the discovery
- `lib/web.js` — ioBroker.web extension entry point
- `io-package.json` — adapter metadata and web-extension configuration
- `i18n/` — language catalogs, one folder per language (`frontend.json`, `server.json`)
- `scripts/` — release and version tooling (`release.mjs`) and the development server (`dev-server.mjs`)
- `kiosk-agent/` — optional Raspberry Pi wall-display agent
- `admin/` — adapter icon (`homeapp.svg` is the source) and instance settings page
- `docs/en/`, `docs/de/` — user guide in English and German
- `docs/MODULES.md` — external module format and SDK

## License and origin

MIT. HomeApp was originally developed as a standalone app with its own server and has since been migrated to a native ioBroker web extension. It was developed with the help of AI tools.
