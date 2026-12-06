![Logo](../../admin/homeapp.png)

# ioBroker HomeApp – Help

ioBroker HomeApp is an integrated smart-home app for wall tablets, phones and desktops. It runs as an extension inside the ioBroker **web** adapter – no extra port, container or server is needed.

![Overview](../screenshots/overview.png)

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Updates](#updates)
- [Setup](#setup)
- [Usage](#usage)
- [Wall tablet and kiosk](#wall-tablet-and-kiosk)
- [Security](#security)
- [Data and backup](#data-and-backup)
- [Troubleshooting](#troubleshooting)

## Requirements

| Component | Version |
| --- | --- |
| js-controller | ≥ 6.0.11 |
| Admin | ≥ 7.0.0 |
| web | ≥ 9.4.0 |
| Node.js | 20.19+ or 22.12+ |

## Installation

Install HomeApp from its own ioBroker repository – then Admin also shows its updates. The repository URL is:

```text
https://github.com/sebheider/ioBroker-HomeApp/releases/latest/download/homeapp-repository.json
```

### From the Admin interface

1. Open **System settings → Repositories**, add a repository named `homeapp` with the URL above, mark it **active** and save.
2. Open **Adapters**, search for **ioBroker HomeApp** and install it.
3. Add an instance of **ioBroker HomeApp**.

### From the command line

```bash
iobroker repo addset homeapp https://github.com/sebheider/ioBroker-HomeApp/releases/latest/download/homeapp-repository.json
iobroker update
iobroker add homeapp
```

### Directly from GitHub

Without the repository, HomeApp can be installed from GitHub (no update notices): in Admin enable **expert mode**, open **Adapters**, click the **GitHub icon** (“Install from custom URL”), choose **Custom**, enter `https://github.com/sebheider/ioBroker-HomeApp` and click **Install** – the interface is built during installation, which can take a few minutes. Or run `npm install https://github.com/sebheider/ioBroker-HomeApp.git` and `iobroker add homeapp` in `/opt/iobroker`. Adding the repository later enables updates for this installation too.

### Switching from `homeapp-gui`

Earlier versions were installed as adapter `homeapp-gui` (URL `/homeapp-gui/`). ioBroker treats the renamed adapter `homeapp` as a new adapter: install it and add an instance as described above. On its first start the new instance copies settings, history and modules from `iobroker-data/homeapp-gui.<n>` of the old instance with the same number. Then delete the old instance and run `iobroker del homeapp-gui`. Bookmarks, home-screen apps, kiosk URLs, webhooks and the Spotify redirect URI must use `/homeapp/` from now on.

## Updates

Every release is published on npm as `iobroker.homeapp` and listed in the HomeApp repository. When the repository is active, Admin shows a new version on **Adapters** with its release notes. Update there or with:

```bash
iobroker upgrade homeapp
```

The app shows “What's new” after an update. Settings, history and installed modules are kept.

### Automatic updates

js-controller can install updates automatically. It only uses the **first** active repository for this, so the HomeApp repository must be first:

1. In **System settings → Repositories** deactivate the other active repositories (e.g. **Stable**), activate `homeapp`, then activate the others again, so `homeapp` is first. Admin still shows updates from all active repositories; automatic updates then apply to HomeApp only.
2. Enable **auto upgrade** for the `homeapp` repository in the same table and save.
3. In the system settings, set the **default upgrade policy** – `patch` (bug fixes) or `minor` (new features); `major` may need manual steps and is not recommended. As only the first repository is used for automatic upgrades, the policy affects HomeApp only. (A policy in `system.adapter.homeapp` itself is not used here, because each upgrade replaces that object from the new `io-package.json`.)

`iobroker repo show` lists the active repositories in their order, whether auto upgrade is enabled and the default policy. js-controller checks for upgrades whenever the repository is refreshed and reports successful and failed upgrades as notifications.

## Setup

1. In the instance settings select the **web adapter instance** (default `web.0`) and save. web loads HomeApp automatically.
2. Open HomeApp at `http(s)://<ioBroker host>:<web port>/homeapp/` – or use the **Open HomeApp** link in the instance list or the tile on web's start page.
3. Without a connection the app starts in **demo mode** with sample data.
4. In the app, enter user and password of an ioBroker user under **Settings → Connections & access**. If web runs without authentication, leave the fields empty.
5. Use **Settings → Devices** to discover devices, map states and assign rooms.

All other features (cameras, weather, energy, Spotify, 3D printers, mower, waste collection, ventilation, Pushover, modules) are also set up in the app under **Settings**. A short help is available in the app under **Settings → Help**.

## Usage

- **Overview**: time, weather, system status and notices at a glance.
- **Rooms, lights, climate, energy**: control devices by room or type, history charts.
- **Scenes**: trigger several actions with one tap.
- **Custom dashboards**: arrange widgets freely.
- **Modules**: external modules extend the app, see [MODULES.md](../MODULES.md).

## Wall tablet and kiosk

Any device with a browser can serve as a wall display. Kiosk mode, night dimming and screensaver are set under **Settings → Display & controls**. Over HTTPS, HomeApp can be installed as an app (PWA).
Choose German or English in **Settings → Display & controls → Interface language**. The choice is saved only in the current browser on the current device.

Optionally, the [kiosk agent](../../kiosk-agent/README.md) controls display, presence radar (LD2410), light and CO₂ sensors on a Raspberry Pi.

## Security

- HomeApp uses web's login, user permissions and HTTPS settings. Enable HTTPS and authentication in web for access from outside your home network.
- The user configured in the app should only be allowed to read and write the states the dashboard needs.
- Only the camera webhook, the kiosk agent endpoints and the health check are reachable without login – each protected by its own token.

## Data and backup

Settings, history and installed modules are stored in the instance data folder (`iobroker-data/homeapp.0`) and are included in the ioBroker backup.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| Page not found (404) | Is the right web instance selected and running? The state `homeapp.0.info.extension` shows whether HomeApp has been loaded. |
| No messages in the HomeApp log | HomeApp runs inside the web process – its messages appear in the log of the web instance. |
| “Frontend nicht gebaut” (“frontend not built”) in the log | The installation was interrupted. Reinstall the adapter or run `npm run build` in the adapter folder. |
| No live values | Check user, password and permissions under **Settings → Connections & access**. |
| Installation fails on a Raspberry Pi | Building the interface needs a lot of memory; increase swap and install again. |

Please report problems and requests as an [issue on GitHub](https://github.com/sebheider/ioBroker-HomeApp/issues).
