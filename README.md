![Logo](admin/homeapp.png)

# ioBroker HomeApp

ioBroker HomeApp is an integrated smart-home app delivered as an **ioBroker.web extension**: it runs inside the [ioBroker web adapter](https://github.com/ioBroker/ioBroker.web), which must be installed. Its interface, API and integrations run inside the web adapter: the browser uses the normal ioBroker web login, and HomeApp reads, subscribes and writes the ioBroker states directly through the web adapter. There is no separate server, HTTP port, Docker container or ioBroker login to configure.

HomeApp started out as a standalone smart-home app with its own server and was migrated to run as an extension of the ioBroker web adapter. It keeps its integrated backend for device control, discovery, history, alerts, cameras, weather, Spotify, printers, lawn mower, kiosk sensors and external modules. All integrations besides ioBroker itself are optional. HomeApp was developed with the help of AI tools.

## Features

- Responsive overview, rooms, lights, climate, energy and custom dashboards
- Live datapoint updates, scenes, device discovery, history charts and state-permission checks
- German and English interface, chosen per device
- Optional cameras of the Synology Surveillance Station or Frigate, with motion and person pop-ups
- Optional weather forecast and radar, waste collection calendar (address or uploaded ICS file, entries assigned to the bins), ventilation advice and Pushover
- Optional OctoPrint/Bambu Lab and Spotify Connect pages
- Manufacturer-independent lawn mower, PV system, heat pump, air conditioner and weather station – fed by any ioBroker adapter, discovered automatically for known adapters
- Kiosk display controls and the Raspberry Pi sensor agent
- Installable external modules, themes, animations and kiosk layout
- Demo mode with a simulated sample installation as an optional preview

The UI is served at `http(s)://<ioBroker-host>:<web-port>/homeapp/`. A wall tablet or kiosk can be any device with a browser; ioBroker stays on its normal host. A Raspberry Pi is optional and is only needed for the separate sensor/display-control agent.

## Install

Requirements: js-controller 6.0.11+, Admin 7.6.20+, web 9.5.0+, Node.js 22+. HomeApp only runs as an extension of the web adapter.

1. Install and start the ioBroker [**web**](https://github.com/ioBroker/ioBroker.web) adapter (9.5.0 or newer). This extension targets `web.0` by default.
2. Add the HomeApp repository so that Admin lists the adapter and shows its updates. In Admin open **System settings → Repositories**, add a repository named `homeapp` with the URL below, mark it **active** and save. Then install **HomeApp** from **Adapters**. Or on the ioBroker host:

   ```bash
   iobroker repo addset homeapp https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
   iobroker update
   iobroker add homeapp
   ```

3. In the instance settings, set **Web adapter instance** to the web instance serving the page (default `web.0`) and save; web loads the extension without a restart. The extension is mounted at `/homeapp/`.
4. Open the URL above (sign in at web if it requires authentication). On first start the **setup assistant** asks which systems you have and guides you in a logical order through connection, device discovery, rooms, device assignment, scenes and the chosen features (PV system, weather, cameras, 3D printer, Spotify, Pushover …); it can be restarted any time under **Settings → General & app**. Every settings section explains its purpose, kind, prerequisites and what builds on it. To look around with sample data first, switch **Settings → Connections & access → Data source** to **Demo (sample data)**.

Devices are switched with the rights of the user logged in at the web adapter; if web runs without authentication, web's **Default user** applies. **Settings → Connections & access → Check write permissions** lists controlled datapoints this user may not write and offers a fix script for the javascript adapter. Operating is open to every logged-in user who may write states (a group with “State permissions → write”); a user without that right may only look, also for the 3D printer and Spotify; only what is simulated (the demo installation, the simulated printer and Spotify player) stays open to them. The settings, the custom start page, modules and the device discovery may only be changed by ioBroker administrators (user `admin` or group "administrator").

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

The discovery goes by the ioBroker standard roles first, for every adapter; the profiles only reserve their composite devices (mower, PV system, heat pump …) and the Hue/Homematic code only adds what the roles do not describe. Devices of other adapters are therefore found through the standard roles (including air conditioners and local weather stations) or assigned by hand; own integration profiles can be placed in `iobroker-data/homeapp.<n>/profiles`. The app shows the state of these adapters under **Settings → Help → Data sources & adapters** and names the adapter instance a page or device takes its data from. Online weather, Spotify, 3D printers, Surveillance Station and Frigate cameras, waste calendars, Pushover and the kiosk sensors are connected directly, without an ioBroker adapter – the setup assistant, every settings section and the help say which functions need an adapter and which run by themselves. Details: [Data sources and adapters](docs/en/README.md#data-sources-and-adapters) ([Deutsch](docs/de/README.md#datenquellen-und-adapter)).

## Languages

The interface is available in German and English. Each device chooses its language under **Settings → Display & controls → Interface language** (Automatic, Deutsch, English); the default for all devices without a choice of their own is set under **Settings → General & app → Default language** (“Automatic” = browser language). Server messages arrive in the language of each browser. Push notifications (Pushover) and other texts without a browser use the app's default language, or the ioBroker system language while it is set to “Automatic”. Log messages are in English.

All texts live in central catalogs at the repository root, keyed semantically (e.g. `settings.connection.dataSource`, placeholders as `{name}`):

- `i18n/<language>/frontend.json` – the interface (bundled into the client build)
- `i18n/<language>/server.json` – server messages, optionally split into area files `server.<area>.json` (a key may appear in only one of them)

To add a language, copy `i18n/en` to `i18n/<code>` and translate the values (keep keys and placeholders, files stay sorted by key), then register the code in `src-www/src/lib/locales/index.ts` (native name and Intl locale) and in `server/src/i18n/index.js` (`LOCALES` and `INTL_TAGS`). The tests check that all catalogs have the same keys and placeholders.

## Updates

Each release is published on npm as `iobroker.homeapp` and listed in the HomeApp repository file above. With the repository active, Admin shows new versions on **Adapters** together with their release notes; update there or with `iobroker upgrade homeapp`. Settings, history and modules are kept.

Automatic updates use js-controller's auto-upgrade, which only reads the **first** active repository – see [Automatic updates](docs/en/README.md#automatic-updates) in the user guide.

## Development

Requirements: Node.js 22.12+; Python 3 for the kiosk agent tests.

```bash
npm ci                    # adapter dependencies and development tools
npm --prefix src-www ci   # interface dependencies
npm run build             # production build of the interface (src-www/dist)
npm test
```

`npm test` runs the unit tests (`npm run test:unit`: server tests in `server/test`, interface tests in `src-www/test`, kiosk agent tests in `kiosk-agent/tests`, release tooling tests in `scripts/test`; the server and interface tests also check the language catalogs) and the package file check of `@iobroker/testing` (`npm run test:package`). `npm run test:integration` installs the adapter into a temporary js-controller, `npm run lint` runs ESLint with the ioBroker configuration. The `server/` folder has no dependencies of its own; it uses those of the adapter package at the repository root.

For frontend work without an ioBroker installation, start the development server and Vite in two terminals:

```bash
node scripts/dev-server.mjs        # API and WebSocket below /homeapp on http://localhost:8099, demo mode
npm --prefix src-www run dev        # Vite on http://localhost:5173/homeapp/, proxies /homeapp/api and /homeapp/ws to :8099
```

The development server mounts the same express app as the web extension, always shows the demo installation and keeps its data in `./data` (change with `--port` and `--data`); it is not part of the adapter package. Live ioBroker data is only available when HomeApp runs inside the web adapter.

The frontend is built with base path `/homeapp/`, which matches the ioBroker web-extension route. The production build must use `npm run build` at the repository root so asset and API URLs target the adapter mount.

### Versioning and releases

The version is the same in `package.json`, `package-lock.json`, `src-www/package.json`, `src-www/package-lock.json`, `server/package.json` and `io-package.json`; `npm run check:version` verifies this together with the changelog below and the io-package news. Changes go under a `### **WORK IN PROGRESS**` heading at the top of the changelog (below the placeholder comment). To release them:

```bash
npm run release -- patch    # or minor, major, an explicit version like 1.2.0-beta.1; add --dry-run to preview
git push origin main v1.0.1 # the command prints the exact line
```

`npm run release` turns `### **WORK IN PROGRESS**` into `### x.y.z (date)`, sets the version in all files, adds the English io-package news (add the other ten languages before pushing – the ioBroker repository expects all of them), commits and creates the tag `vx.y.z`. The pushed tag runs the deploy job of `.github/workflows/test-and-release.yml` after the tests: it checks the versions, builds the interface, creates the GitHub release with the changelog entry and attaches `homeapp-repository.json` (the ioBroker repository file for update checks) and the installable `iobroker.homeapp-x.y.z.tgz`; the package is published on npm last, and a failure of that step does not fail the release. Publishing uses npm trusted publishing, without a token: the package settings on npmjs.com must name this repository and the workflow `test-and-release.yml`. Versions with a prerelease part go to the npm tag `next` and are not offered as updates.

## Project layout

- `src-www/` — React/TypeScript interface (built into `src-www/dist`)
- `server/` — server part of the web extension: API, ioBroker access through web's adapter object and integrations (ES modules, no dependencies of its own); `server/src/integrations/` holds the integration profiles of the discovery
- `lib/web.js` — ioBroker.web extension entry point
- `io-package.json` — adapter metadata and web-extension configuration
- `i18n/` — language catalogs, one folder per language (`frontend.json`, `server.json`)
- `scripts/` — release and version tooling (`release.mjs`), the development server (`dev-server.mjs`) and the test runner of the kiosk agent (`test-kiosk.mjs`)
- `kiosk-agent/` — optional Raspberry Pi wall-display agent
- `admin/` — adapter icon (`homeapp.svg` is the source) and instance settings page
- `docs/en/`, `docs/de/` — user guide in English and German
- `docs/MODULES.md` — external module format and SDK

## Changelog

<!--
	Placeholder for the next version (at the beginning of the line):
	### **WORK IN PROGRESS**
-->

Older changes are in [CHANGELOG_OLD.md](CHANGELOG_OLD.md).

### **WORK IN PROGRESS**

#### Added

- **Step-by-step discovery.** The automatic device discovery can be limited to object folders (e.g. `hue.0`), ioBroker rooms and functions before it runs, so large installations are set up part by part; the folder list shows how many devices are set up already, and the scene "All lights off" grows with every part instead of being replaced.
- **Reset** next to "Discover automatically" removes all rooms, devices and scenes (and the PV / weather station datapoints) from the settings for a fresh start; it becomes final with "Save".

#### Changed

- CI: the GitHub release (release notes, `homeapp-repository.json`, installable package) is created before the package is published on npm; a failing npm publish no longer prevents the release.

### 1.5.0 (2026-12-11)

#### Added

- **Web components of ioBroker adapters.** Custom dashboards show the web components that adapters bring (for example ping, openweathermap, echarts, eventlist, fullcalendar), with the settings the adapter describes. Everything a component reads or writes goes through the HomeApp server with the rights of the ioBroker user; passwords and secrets in objects are never passed on. Components written with React need web 9.2 or newer.

#### Changed

- **View-only users.** Operating the home – switching, scenes, acknowledging notifications, the controls of the 3D printer, Spotify and modules – needs the right to write states (a group with “State permissions → write”). A user without it may only look; HomeApp refuses the request with 403. Before, such a user could still control what ioBroker does not check itself (printer, Spotify, notifications). A web instance without authentication shows a view-only HomeApp when its default user may not write states. What is only simulated stays open: in demo mode such a user may still switch the simulated devices, run scenes and acknowledge the notifications, and may use the simulated 3D printer and Spotify player.

### 1.4.0 (2026-12-11)

#### Added

- **Frigate cameras.** Besides the Synology Surveillance Station, HomeApp shows the cameras of a Frigate NVR (Settings → Connections & access → Frigate): camera list, snapshots and the MJPEG live view come from the Frigate API (port 5000, or 8971 with login). Motion and person detections come from the datapoints of the ioBroker.frigate adapter (`<instance>.<camera>.motion` / `.person`), which every Frigate camera uses unless other datapoints are set for it; a datapoint that counts (people) triggers when it rises above zero.

#### Fixed

- **Security:** users who are not ioBroker administrators could still change the settings, the start page and the modules or run the device discovery by writing the address of these functions differently (upper case letters, a trailing slash). The administrator check now covers every spelling the app accepts.
- Camera pictures that are not 16:9 (e.g. a wide panorama camera) filled only the upper part of their tile on the cameras page, the dashboard and the security panel; they now fill the tile.

### 1.3.1 (2026-12-10)

#### Changed

- **Requirements of the official ioBroker repository.** The interface sources moved from `client/` to `src-www/`, and the package no longer builds anything during the installation (no `prepare` script): it is installed from the ioBroker repository – installed directly from GitHub, the built interface would be missing. Node.js 22 or newer and Admin 7.6.20 or newer are required.
- The changelog lives in this README (format of the ioBroker repository), older entries in CHANGELOG_OLD.md; the app takes its version and "What's new" from it.
- The instance settings are translated into all eleven ioBroker languages.
- The timers of the server run through the adapter, so they end together with the web instance.
- CI: the standard workflow `test-and-release.yml` with ESLint (`@iobroker/eslint-config`), the package file checks, unit and integration tests (`@iobroker/testing` 6) on Linux, Windows and macOS with Node.js 22, 24 and 26, and the release job with `ioBroker/testing-action-deploy` and npm trusted publishing.

### 1.3.0 (2026-12-10)

#### Changed
- **Version jump to 1.3.0.** The internal version numbering and the versions on npm did not match: npm already carried the versions 1.1.0, 1.1.1 and 1.2.0 from earlier publishing, while the project counted 0.x internally. An installation of one of those versions would never have been offered 0.x as an update. To make updates go only forward again, the numbering continues at 1.3.0. Functionally 1.3.0 follows 0.11.0 directly.
- **Prepared for the official ioBroker repository.** The adapter title is "HomeApp" (without "ioBroker"), the deprecated `common.title` is gone, `common.compact` is `false` (HomeApp runs inside the web adapter), the release news come in all languages, and the package files are checked against the repository rules with `@iobroker/testing` (`npm run test:package`, also in the CI checks).
- The README describes HomeApp as a standalone app migrated to an ioBroker web extension and notes that it was developed with the help of AI tools; new screenshots in `docs/screenshots`.

### 0.11.0 (2026-12-10)

#### New
- **Setup assistant.** On the first start it asks which systems the home has and then guides an administrator through the configuration in the order the sections build on each other: connection, device discovery, rooms, device assignment, scenes, then the chosen features (PV system, weather, lawn mower, ventilation, Surveillance Station and cameras, waste calendar, 3D printer, Spotify, kiosk sensors, notifications) and Pushover last. Every step is the matching settings section and is saved on "Save & continue"; modules not chosen are hidden. It can be restarted any time under Settings → General & app or Help; installations that already have rooms or devices do not open it by themselves.
- **Explanations in the settings.** Every section explains what it is for, of which kind it is (connection, home, feature, this device only, app), what it requires and what builds on it – each with its setup state and a link into the named section. The help shows the recommended setup order. All explanations come from the language files.
- **Which functions need an ioBroker adapter – and which run by themselves.** The setup assistant splits the systems into "From ioBroker – adapter required" (devices, PV system, lawn mower, notifications, ventilation) and "Built into the app – no adapter needed" (weather, cameras, waste calendar, Pushover, 3D printer, Spotify, kiosk sensors) and names the adapter each one needs with the live state of the known adapters. Every settings section shows its data source, and the help has an overview "Where does the data come from?".
- **Waste calendar from an uploaded ICS file.** Besides the calendar address, an .ics file can be uploaded. Only one source applies: uploading again or switching to an address deletes all previous dates on saving and replaces them; until then the previous calendar stays active.
- **Assignment of the waste calendar entries.** Calendars name their dates differently, so after testing an address or uploading a file the settings ask which field holds the kind of collection (title, description, category or location) and which entry is which bin – with the recognised kind as default, an own name, and "ignore" for entries that are no collection. Unrecognised entries are marked; the preview of the next dates follows the assignment before it is saved.

#### Fixed
- The open list of drop-down fields was hard to read in the dark design (dark text on a dark background); it now uses the colours of the design in both colour schemes.
- The camera pop-up showed the text key "common.motion" instead of "Motion".

### 0.10.2 (2026-12-09)

#### Changed
- **The device discovery goes by the ioBroker standard roles first**, the same way for every adapter. Integration profiles only reserve their composite devices (lawn mower, PV system, heat pump, air conditioner, weather station); the Hue and Homematic code only adds the Hue room scenes and devices without suitable roles. Names come from the channel without adapter suffixes, rooms from room enums, "floor - room - device" names or room words.
- "All lights off" contains lights only; Homematic switch actuators are switches. A switch counts as a light when it is assigned to the function "Light" in ioBroker.
- Settings, the custom start page, modules, the device discovery, the datapoint search and linked accounts can only be changed by ioBroker administrators; other users see the settings read-only and keep operating the home. The webhook and kiosk tokens are only shown to administrators.
- Taking over a discovery again leaves devices that are set up unchanged: discovered devices whose datapoints a device already uses are skipped.
- The project moved to `https://github.com/sebheider/ioBroker.homeapp` (ioBroker naming), so Admin can install HomeApp from its GitHub address again; js-controller derives the adapter name from the repository name. Old addresses, including the repository URL for updates, are redirected.

#### Fixed
- The discovery no longer proposes a second blind for the read-only status channel of a blind actuator, and no device for Hue room groups.

#### Removed
- Guesses that only fit one home: rooms from things in a name (floor lamp, cupboard, coffee …) and the coffee-machine exception of "All lights off".

### 0.10.1 (2026-12-09)

#### Fixed
- Installation without the HomeApp repository: every GitHub release now carries the installable package `iobroker.homeapp-<version>.tgz` with the built interface, and the guide describes the ways that work (`iobroker url iobroker.homeapp`, the npm package address in Admin, the package file). The "Source code" archives and the GitHub project URL could not be installed ("Cannot install …: 0").
- The published package no longer contains the build step, so npm does not list HomeApp among the install scripts waiting for approval.

### 0.10.0 (2026-12-09)

#### New
- **German and English interface.** Choose the language per device under Settings → Display & controls and a default for all devices under Settings → General & app; "Automatic" follows the browser. Push notifications use the default language, or the ioBroker system language.
- Messages of the server (errors, notifications, waste and ventilation hints, printer and Spotify states, push notifications) arrive in the language of each browser; dates and numbers follow its regional format.
- All texts live in central language files (`i18n/<language>/`), so further languages can be added without touching the code.
- **Data sources & adapters.** Settings → Help lists the ioBroker adapters the device discovery knows – lawn mower, PV system, heat pump, air conditioner, weather station, lights, Homematic – with the state of their instance and what to do when one is missing. Pages, settings and the device editor name the adapter instance their data comes from, and the discovery names the integrations its proposal is based on.
- Lawn mower, PV system, heat pump, air conditioner and weather station are manufacturer independent: the discovery uses declarative integration profiles (Navimow, E3/DC, Daikin, WeatherMan built in; own profiles in `iobroker-data/homeapp.<n>/profiles`) and finds air conditioners and local weather stations of any adapter through the ioBroker standard roles.
- Lawn mowers of other manufacturers: custom state values (e.g. numeric states) and one shared command datapoint with a value per command. The device editor takes over all datapoints and options of a discovered lawn mower, heat pump or air conditioner with "Search ioBroker".

#### Changed
- **HomeApp talks to ioBroker directly through the web adapter.** There is no ioBroker address, user or password to enter any more: devices are switched with the rights of the user logged in at the web adapter (or its default user when authentication is off), and "Check write permissions" checks exactly that user.
- Settings → Connections & access now only chooses the data source – live ioBroker data or the demo installation – next to the Surveillance Station. New installations start with live data; existing settings are taken over automatically.
- Requires ioBroker.web 9.5.0 or newer. Log messages are in English.
- The areas are named generically: "Rasenmäher" (lawn mower) instead of "Mähroboter", "PV-Anlage" (PV system) for the energy system settings; texts no longer assume Navimow.
- Internal: the code is reorganised by area, documented with detailed English comments, formatted consistently (Prettier, checked in CI) and covered by more tests.

#### Removed
- The standalone server mode (own port, HTTPS, Basic Auth, environment variables) and the old socket connection to ioBroker.

## License

MIT License

Copyright (c) 2026 Sebastian Heider <ioBroker.homeapp@gmx.de>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
