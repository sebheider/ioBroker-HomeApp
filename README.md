![Logo](admin/homeapp.png)

# ioBroker HomeApp

ioBroker HomeApp is an integrated smart-home app delivered as an **ioBroker.web extension**. Its interface, API and integrations run below the web adapter, so the browser uses the normal ioBroker web login and no separate Docker container or HTTP port is needed.

The project is based on [HomeApp Generic](https://github.com/sebheider/homeapp-generic) and keeps its integrated backend for device control, discovery, history, alerts, cameras, weather, Spotify, printers, mower, kiosk sensors and external modules. The web extension connects to the configured ioBroker `web` instance over its local Socket.IO endpoint. All other integrations remain optional.

## Features

- Responsive overview, rooms, lights, climate, energy and custom dashboards
- Live datapoint updates, scenes, device discovery, history charts and state-permission checks
- Optional Surveillance Station cameras and motion pop-ups
- Optional weather forecast and radar, waste collection calendar, ventilation advice and Pushover
- Optional OctoPrint/Bambu Lab, Spotify Connect and Navimow pages
- Kiosk display controls and the Raspberry Pi sensor agent
- Installable external modules, themes, animations and kiosk layout

The UI is served at `http(s)://<ioBroker-host>:<web-port>/homeapp/`. A wall tablet or kiosk can be any device with a browser; ioBroker stays on its normal host. A Raspberry Pi is optional and is only needed for the separate sensor/display-control agent.

## Install

Requirements: js-controller 6.0.11+, Admin 7+, web 9.4.0+.

1. Install and start the ioBroker **web** adapter. This extension targets `web.0` by default.
2. Add the HomeApp repository so that Admin lists the adapter and shows its updates. In Admin open **System settings → Repositories**, add a repository named `homeapp` with the URL below, mark it **active** and save. Then install **ioBroker HomeApp** from **Adapters**. Or on the ioBroker host:

   ```bash
   iobroker repo addset homeapp https://github.com/sebheider/ioBroker-HomeApp/releases/latest/download/homeapp-repository.json
   iobroker update
   iobroker add homeapp
   ```

   Without the repository you can still install from GitHub: in Admin enable expert mode, open **Adapters**, click the GitHub icon, choose **Custom**, enter `https://github.com/sebheider/ioBroker-HomeApp` and click **Install**, or run `npm install https://github.com/sebheider/ioBroker-HomeApp.git` and `iobroker add homeapp` in `/opt/iobroker`. Such an installation is not offered updates; adding the repository later fixes that.

3. In the instance settings, set **Web adapter instance** to the web instance serving the page (default `web.0`) and save; web loads the extension without a restart. The extension is mounted at `/homeapp/`.
4. Open the URL above. On first start, use **Settings → Connections** to enter an ioBroker user and password for the local web adapter connection. Give that account only the state access the dashboard needs. If web authentication is disabled, leave the credentials empty.

The user guide with setup, kiosk, security and troubleshooting notes is available in [English](docs/en/README.md). Short help is also shown on the **Help** tab of the instance settings and in the app under **Settings → Help**.

Installed as `homeapp-gui` before? See [Switching from `homeapp-gui`](docs/en/README.md#switching-from-homeapp-gui).

The adapter instance's data directory stores the app settings, history and installed modules. Use the web adapter's HTTPS and access-control settings for browser access; the app API and webhook tokens are served under the adapter path.

## Updates

Each release is published on npm as `iobroker.homeapp` and listed in the HomeApp repository file above. With the repository active, Admin shows new versions on **Adapters** together with their release notes; update there or with `iobroker upgrade homeapp`. Settings, history and modules are kept.

Automatic updates use js-controller's auto-upgrade, which only reads the **first** active repository – see [Automatic updates](docs/en/README.md#automatic-updates) in the user guide.

## Development

Requirements: Node.js 20.19+ (20.x) or 22.12+.

```bash
npm install
npm test
npm run build
```

The frontend is built with base path `/homeapp/`; this matches the ioBroker web-extension route. Server unit tests run under `server/`, client tests under `client/`, and the kiosk agent tests under `kiosk-agent/`.

For frontend work, run the HomeApp server with `PORT=8099 node server/src/index.js` and the Vite dev server with `npm --prefix client run dev`. The production build must use `npm run build` at the repository root so asset and API URLs target the adapter mount.

### Versioning and releases

The version is the same in `package.json`, `client/` and `server/` (including their lock files) and `io-package.json`; `npm run check:version` verifies this together with `CHANGELOG.md` and the io-package news. Changes go under `## [Unreleased]` at the top of `CHANGELOG.md`. To release them:

```bash
npm run release -- patch    # or minor, major, an explicit version like 1.2.0-beta.1; add --dry-run to preview
git push origin main v1.0.1 # the command prints the exact line
```

`npm run release` turns `[Unreleased]` into `## [x.y.z] – date`, sets the version in all files, adds the English io-package news, commits and creates the tag `vx.y.z`. The pushed tag starts the release workflow, which publishes the package on npm, creates the GitHub release with the changelog section and attaches `homeapp-repository.json` (the ioBroker repository file for update checks). Publishing needs either an `NPM_TOKEN` secret or npm trusted publishing for this repository and `release.yml`. Versions with a prerelease part go to the npm tag `next` and are not offered as updates.

## Project layout

- `client/` — React/TypeScript interface
- `server/` — API and integrations hosted by the web extension
- `lib/web.js` — ioBroker.web extension entry point
- `io-package.json` — adapter metadata and web-extension configuration
- `scripts/` — release and version tooling (`release.mjs`)
- `kiosk-agent/` — optional Raspberry Pi wall-display agent
- `admin/` — adapter icon (`homeapp.svg` is the source) and instance settings page
- `docs/en/` — English user guide (`docs/de/README.md` links to it)
- `docs/MODULES.md` — external module format and SDK

## License and origin

MIT. The UI and backend originate from [HomeApp Generic](https://github.com/sebheider/homeapp-generic); this repository packages that app as a native ioBroker web extension.
