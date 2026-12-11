![Logo](../../admin/homeapp.png)

# ioBroker HomeApp – Help

ioBroker HomeApp is an integrated smart-home app for wall tablets, phones and desktops. It runs as an extension inside the ioBroker **web** adapter and reads, subscribes and writes the ioBroker states directly through it – no extra port, container, server or ioBroker login is needed.

![Overview](../screenshots/overview.png)

This guide is also available in [German](../de/README.md).

## Contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Updates](#updates)
- [Setup](#setup)
- [Data sources and adapters](#data-sources-and-adapters)
- [Connection and permissions](#connection-and-permissions)
- [Languages](#languages)
- [Usage](#usage)
- [Web components of ioBroker adapters](#web-components-of-iobroker-adapters)
- [Waste collection calendar](#waste-collection-calendar)
- [Wall tablet and kiosk](#wall-tablet-and-kiosk)
- [Security](#security)
- [Data and backup](#data-and-backup)
- [Troubleshooting](#troubleshooting)

## Requirements

| Component | Version |
| --- | --- |
| js-controller | ≥ 6.0.11 |
| Admin | ≥ 7.6.20 |
| web | ≥ 9.5.0 |
| Node.js | ≥ 22 |

HomeApp only runs as an extension of the web adapter; there is no standalone mode with its own port.

## Installation

Install HomeApp from its own ioBroker repository – then Admin also shows its updates. The repository URL is:

```text
https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
```

### From the Admin interface

1. Open **System settings → Repositories**, add a repository named `homeapp` with the URL above, mark it **active** and save.
2. Open **Adapters**, search for **HomeApp** and install it.
3. Add an instance of **HomeApp**.

### From the command line

```bash
iobroker repo addset homeapp https://github.com/sebheider/ioBroker.homeapp/releases/latest/download/homeapp-repository.json
iobroker update
iobroker add homeapp
```

### Without internet access on the ioBroker host

Every [GitHub release](https://github.com/sebheider/ioBroker.homeapp/releases/latest) carries the file `iobroker.homeapp-<version>.tgz` with the built interface in its assets. Copy it to the host and install it with `iobroker url /path/to/iobroker.homeapp-<version>.tgz` (or through the file installation of Admin); keep the file name. Such an installation is only offered updates once the repository is added.

The state directly from GitHub (Admin "Install from own URL" with the project address) and the **"Source code (zip/tar.gz)"** archives of a release cannot be installed: they lack the built interface.

### Switching from `homeapp-gui`

Earlier versions were installed as adapter `homeapp-gui` (URL `/homeapp-gui/`). ioBroker treats the renamed adapter `homeapp` as a new adapter: install it and add an instance as described above. On its first start the new instance copies settings, history and modules from `iobroker-data/homeapp-gui.<n>` of the old instance with the same number. Then delete the old instance and run `iobroker del homeapp-gui`. Bookmarks, home-screen apps, kiosk URLs, webhooks and the Spotify redirect URI must use `/homeapp/` from now on. An ioBroker address, user and password stored by the old version are no longer used (see [Connection and permissions](#connection-and-permissions)).

## Updates

Every release is published on npm as `iobroker.homeapp` and listed in the HomeApp repository. When the repository is active, Admin shows a new version on **Adapters** with its release notes. Update there or with:

```bash
iobroker upgrade homeapp
```

The app shows “What's new?” after an update. Settings, history and installed modules are kept.

Coming from a version that still asked for an ioBroker user and password? Nothing needs to be done: on the first start HomeApp removes the stored address and credentials and shows the live data of this ioBroker. Only a demo mode you had chosen by hand stays switched on.

### Automatic updates

js-controller can install updates automatically. It only uses the **first** active repository for this, so the HomeApp repository must be first:

1. In **System settings → Repositories** deactivate the other active repositories (e.g. **Stable**), activate `homeapp`, then activate the others again, so `homeapp` is first. Admin still shows updates from all active repositories; automatic updates then apply to HomeApp only.
2. Enable **auto upgrade** for the `homeapp` repository in the same table and save.
3. In the system settings, set the **default upgrade policy** – `patch` (bug fixes) or `minor` (new features); `major` may need manual steps and is not recommended. As only the first repository is used for automatic upgrades, the policy affects HomeApp only. (A policy in `system.adapter.homeapp` itself is not used here, because each upgrade replaces that object from the new `io-package.json`.)

`iobroker repo show` lists the active repositories in their order, whether auto upgrade is enabled and the default policy. js-controller checks for upgrades whenever the repository is refreshed and reports successful and failed upgrades as notifications.

## Setup

1. In the instance settings select the **web adapter instance** (default `web.0`) and save. web loads HomeApp automatically, without a restart.
2. Open HomeApp at `http(s)://<ioBroker host>:<web port>/homeapp/` – or use the **Open HomeApp** link in the instance list or the tile on web's start page. If web requires authentication, sign in on web's login page with your ioBroker user.
3. On first opening, the **setup assistant** starts (for ioBroker administrators). It first asks for the language and the systems you have, then guides you through the setup in the order in which the sections build on each other: connection, device discovery, rooms, assignment of the devices, scenes and then the chosen features – PV system, weather, lawn mower, ventilation, Surveillance Station and cameras, waste calendar, 3D printer, Spotify, kiosk sensors, notifications and finally Pushover, which delivers what the others report. “Save & continue” saves every step; “Continue later” interrupts, “Set up without the assistant” skips it. Modules you do not choose (weather, 3D printer, Spotify, lawn mower) are hidden and can be switched on again under **Settings → Modules**.
4. Restart the assistant any time under **Settings → General & app** or **Settings → Help**; existing settings are kept and shown in the steps. Installations that already had rooms or devices do not open it by themselves.

Every section of the settings explains in a box **what it is for**, its **kind** (connection, home, feature, this device only or app), what it **requires** and what **builds on it** – each with whether it is set up yet and a click into the named section. **Settings → Help** shows the recommended setup order. Choose the language for this device under **Settings → Display & controls** and as default for all devices under **Settings → General & app** (see [Languages](#languages)).

All other features (cameras, weather, PV system, Spotify, 3D printers, lawn mower, waste collection, ventilation, Pushover, modules) are also set up in the app under **Settings**. Saved settings apply to all devices – except **Display & controls**, which takes effect immediately and only on the current device. A short help is available in the app under **Settings → Help**.

## Data sources and adapters

HomeApp does not talk to your devices itself; it takes all device data from ioBroker. A lawn mower, PV system, heat pump, air conditioner or weather station therefore only appears once the **manufacturer's ioBroker adapter** is installed, running and providing its datapoints. HomeApp itself is manufacturer independent: a device is a type (e.g. lawn mower) plus a mapping of its functions (state, battery, start …) to arbitrary ioBroker datapoints.

### What needs an ioBroker adapter?

| Function | Data source | What you need |
| --- | --- | --- |
| Devices (lights, heating, blinds, switches, sensors, heat pump, air conditioner, lawn mower) | ioBroker adapter | the manufacturer's adapter, e.g. `hue`, `hm-rpc`, `daikin-cloud`, `navimow` |
| Scenes | ioBroker adapter | the adapters of the switched devices |
| PV system / energy | ioBroker adapter | the adapter of the inverter or battery, e.g. `e3dc-rscp` |
| Notifications | ioBroker adapter | the adapters of the monitored datapoints (e.g. window contacts) |
| Ventilation | partly direct, partly adapter | room sensors from ioBroker adapters or a wall display with a CO₂ sensor; outdoor values from the weather |
| Weather: forecast and rain radar | built into the app | nothing (Open-Meteo, RainViewer) |
| Weather: own weather station | ioBroker adapter (optional) | e.g. `mqtt` (WeatherMan) or the adapter of your station |
| Cameras | built into the app | access to the Synology Surveillance Station and/or the address of Frigate; Frigate detections through the `frigate` adapter |
| 3D printer | built into the app | OctoPrint or Bambu Lab on the network |
| Spotify | built into the app | Spotify account and a Spotify app of your own (client ID) |
| Waste collection calendar | built into the app | iCal/webcal address or ICS file |
| Pushover | built into the app | Pushover account (the ioBroker adapter `pushover` is not needed) |
| Kiosk sensors | built into the app | kiosk agent on the Raspberry Pi |

The app always shows where the data comes from:

- The **setup assistant** splits the systems into "From ioBroker – adapter required" and "Built into the app – no adapter needed", names the adapter each system needs and shows the state of the known adapters.
- Every section of the **settings** names its **data source** in its explanation box (ioBroker adapter required, built into the app, partly both, or app setting) – for devices, PV system and weather with the state of the known adapters.
- **Settings → Help → Where does the data come from?** lists all sections by their data source.
- **Settings → Help → Data sources & adapters** lists the adapters the automatic device discovery knows, with area, manufacturer, the state of the instance (running, stopped, not installed) and the number of devices using it – plus what to do when an adapter is missing.
- The lawn mower and energy pages, the PV system and weather settings and the device editor show "Data from ioBroker, adapter …" with the adapter instance (e.g. `navimow.0`) below their heading.
- The automatic device discovery names the integrations its proposal comes from.

### Known adapters

| Area | Manufacturer | ioBroker adapter |
| --- | --- | --- |
| Lawn mower | Segway Navimow | `navimow` |
| PV system | E3/DC | `e3dc-rscp` |
| Heat pump, air conditioner | Daikin | `daikin-cloud` |
| Weather station | WeatherMan (MQTT) | `mqtt` |
| Lights | Philips Hue | `hue` |
| Heating, blinds, switches, sensors | Homematic / HomematicIP | `hm-rpc` |

### How the discovery searches

1. **Integration profiles** reserve the datapoints of composite devices – lawn mower, PV system, heat pump, air conditioner with setpoints per operating mode, weather station – which the standard roles do not describe as a whole.
2. **Standard roles and functions** (ioBroker type-detector) decide everything else, the same way for every adapter: lights, switches, thermostats, blinds, sensors, air conditioners and a weather station. Only what can be operated is taken (a read-only status channel does not become a second device). The room comes from room enums (`enum.rooms`), names following the scheme "floor - room - device" (e.g. "EG - Küche - Rollade") or a room word in the name; otherwise the device goes to "Other".
3. **Hue and Homematic** then only add what the roles do not describe: the scenes of Hue rooms and devices without suitable roles.

Every datapoint belongs to exactly one device. The scene "All lights off" contains lights only; a switch actuator or socket counts as a light when it is assigned to the function "Light" (`enum.functions`) in ioBroker. When a discovery is taken over again, devices that are set up stay unchanged: a discovered device whose datapoints a device already uses is skipped.

**Step by step:** with many devices, limit the discovery before it runs – to object folders (an adapter instance such as `hue.0` or a folder below it such as `zigbee.0.Kitchen`), ioBroker rooms (`enum.rooms`) and functions (`enum.functions`). Several entries of one kind add up (room A or room B), the kinds narrow each other (folder `hue.0` in the room "Kitchen"). The list shows how many devices of a folder are set up already, so you can work through the installation part by part; every run only adds, and the scene "All lights off" grows with the lights of each part. **Reset** next to **Discover automatically** removes all rooms, devices and scenes as well as the datapoints of the PV system and the weather station – for a fresh start; nothing is lost before **Save**.

### Other manufacturers

- **Standard roles:** the discovery finds devices of any adapter that sets the ioBroker standard roles – lights, switches, thermostats, blinds and sensors, air conditioners (role `level.mode.airconditioner`) and local weather stations (measurements such as `value.temperature`, `value.humidity`, `value.speed.wind`; internet forecasts with a weather icon are not taken as a station).
- **By hand:** assign everything else under **Settings → Devices**, **PV system** or **Weather**. A PV system is only discovered through known adapters, because the roles are ambiguous for it.
- **Take over from an ioBroker adapter:** in the device editor of a lawn mower, heat pump or air conditioner, "Search ioBroker" finds a matching device and fills in all datapoints and options at once.
- **Lawn mower:** the app recognises states such as `isRunning` (navimow) or `GOING_HOME` (Husqvarna). If an adapter reports other values, e.g. numbers, map them under **Custom state values** (`7:mowing, 1:docked`; states: mowing, returning, paused, docked, charging, idle, mapping, lifted, error, update, selftest, offline). If the adapter has one shared command datapoint instead of one button per command, enter it as **Command datapoint** and set the values under **Command values** (`start:1, pause:2, home:3`; commands: start, pause, resume, home, refresh, resetMap).

### Own integration profiles

To teach the discovery another adapter you need no code, just an integration profile: a JSON file describing where the adapter keeps its datapoints. Put it into the data folder of the instance, e.g. `iobroker-data/homeapp.0/profiles/mymower.json`. An own profile with the `id` of a built-in one replaces it; invalid profiles are listed under **Data sources & adapters**. Example for a mower whose adapter creates one folder with `status.state` per device:

```json
{
  "id": "mymower",
  "categories": ["mower"],
  "vendor": "My mower",
  "adapter": "mymower",
  "units": { "anchor": ["^mymower\\.\\d+\\.[^.]+\\.status\\.state$"], "base": "strip:.status.state" },
  "devices": [
    {
      "type": "mower",
      "id": "mymower_{unit}",
      "name": { "read": "info.name", "fallback": "Lawn mower" },
      "states": { "state": "status.state", "battery": "status.battery", "command": "control.command" },
      "options": {
        "stateMap": [{ "value": "1", "label": "mowing" }, { "value": "2", "label": "docked" }],
        "commandValues": [{ "value": "start", "label": "1" }, { "value": "home", "label": "3" }]
      }
    }
  ]
}
```

- `categories`: `mower`, `pv`, `heatpump`, `climate`, `weatherStation`; `adapter`: the name of the ioBroker adapter (whose state the help shows).
- `units`: `anchor` are regular expressions for datapoints that identify a device; `base` determines the device path (`parent`, `device` or `strip:<suffix>`). All other paths are relative to it; `{instance}.info.connection` refers to a datapoint of the adapter instance.
- `devices` creates devices (type, datapoints, options, operating modes), `energy` the PV system, `weatherStates` the weather station. Texts may be written directly into the profile.

The built-in profiles in [`server/src/integrations/profiles`](../../server/src/integrations/profiles) serve as templates; the full format is described in [`server/src/integrations/profiles.js`](../../server/src/integrations/profiles.js) and [`engine.js`](../../server/src/integrations/engine.js). After saving a profile, restart the web instance and run the discovery again.

### Without an ioBroker adapter

HomeApp talks to some services directly: online weather and rain radar (Open-Meteo, RainViewer), Spotify, 3D printers (OctoPrint, Bambu Lab), cameras (Synology Surveillance Station, Frigate), waste collection calendars (iCal address or uploaded ICS file), Pushover and the kiosk sensors. Their credentials are set in the respective settings; see the table [What needs an ioBroker adapter?](#what-needs-an-iobroker-adapter).

## Connection and permissions

HomeApp runs inside the web adapter and uses its connection to ioBroker: it reads and subscribes the states its configuration needs and writes commands directly – there is no ioBroker host, port, user or password to configure. **Settings → Connections & access** contains the data source, the write permission check and the camera systems Synology Surveillance Station and Frigate.

### Data source

| Data source | Content |
| --- | --- |
| **Live (ioBroker)** | The datapoints of this ioBroker. New installations start with it. |
| **Demo (sample data)** | A simulated sample installation to try things out. |

In demo mode the sample installation replaces rooms, devices, energy, scenes, cameras and the weather station. Your own configuration is kept and is back as soon as you switch to **Live (ioBroker)** and save. Automatic discovery and the write permission check are not available in demo mode, and Pushover sends no event messages (the test message still works). The chip next to the title shows the state: **Demo**, **Connected** or **Disconnected**.

### Write permissions

- **Reading:** HomeApp reads the datapoints named in its configuration with the rights of the web adapter.
- **Writing** (switching devices, running scenes, controls of modules) happens with the rights of the **user logged in at the web adapter**. If web runs without authentication, web's **Default user** setting applies. ioBroker checks the group permissions (“State permissions → write”) and the permissions of every single object (owner, owner group, others).

**Check write permissions** (Settings → Connections & access, only with live data) checks the user of the current browser and shows

- the user and their groups and how many controlled datapoints were checked,
- whether any of the user's groups may write states at all – if not, enable it under Users/Groups in ioBroker Admin,
- the datapoints this user may not write – typically because they belong to the administrator group and only allow others to read,
- IDs that do not exist (“Not found”).

For blocked datapoints it offers two fixes:

- **Option A (recommended):** a ready-made script for the **javascript** adapter. Create it as a new script and run it once; it grants “Others may write” on exactly these datapoints. Check again after adding devices and run the script again.
- **Option B (simpler, but broader):** add the user to the owner group of these datapoints. The user then has all permissions of that group, including deleting and creating objects.

If switching a device fails with “No write permission for this datapoint”, run this check in the browser where the error occurred.

### Changing the settings

Every user logged in at the web adapter who may write states – one of their groups has “State permissions → write” – may operate the home. A user without that right may only look: HomeApp refuses switching, scenes, acknowledging notifications and the controls of the 3D printer, Spotify and modules for them, also for devices that ioBroker does not check itself. This gives a web instance without authentication a view-only HomeApp: give it a default user whose groups may not write states. Only what is simulated stays open to such a user: in demo mode they may switch the simulated devices, run scenes and acknowledge notifications – nothing of it reaches ioBroker –, and they may use the simulated 3D printer and Spotify player as long as no real printer or account is set up. Web components of adapters keep exactly the rights ioBroker gives the user (see [Web components of ioBroker adapters](#web-components-of-iobroker-adapters)). The settings for all devices, the custom start page, modules, the device discovery, the datapoint search and linked accounts (Spotify) may only be changed by an **ioBroker administrator** – the user `admin` or a member of the group "administrator". Other users see the settings read-only; **Display & controls** only applies to their device and can still be changed. If web runs without authentication, web's default user applies – if it is no administrator, the settings can only be changed after authentication is switched on.

### Surveillance Station

The Synology Surveillance Station is configured in the same section (host, port, account, two-factor code, motion webhooks). Cameras, previews and pop-ups are set up under **Settings → Cameras & pop-ups**.

### Frigate

A [Frigate](https://frigate.video) NVR is added in the same section: host and port (5000 inside the local network without login, 8971 with user name and password over HTTPS). HomeApp reads the camera list from Frigate, fetches the snapshots (`/api/<camera>/latest.jpg`) and shows the MJPEG live view Frigate renders in the detect resolution in the large view and in the pop-up. The cameras appear next to those of the Surveillance Station; their id starts with `frigate-`.

Motion and people are reported by the ioBroker adapter `frigate`: enter its instance (e.g. `frigate.0`), then `frigate.0.<camera>.motion` and `frigate.0.<camera>.person` (number of people detected) trigger the pop-ups. **Settings → Cameras & pop-ups** takes other datapoints per camera.

## Languages

HomeApp is available in German and English.

| Setting | Where | Applies to |
| --- | --- | --- |
| **Interface language** – Automatic / Deutsch / English | Settings → Display & controls | This device and browser only. **Automatic** follows the default language of the app. |
| **Default language** – Automatic (browser language) / Deutsch / English | Settings → General & app | All devices without a language of their own, and push notifications. |

The interface language is therefore determined in this order: the language chosen on the device → the default language of the app → the browser language (the first of the browser's preferred languages that HomeApp supports, otherwise English). The choice of a device is stored in its browser; clearing the browser data resets it to **Automatic**.

- Messages of the server (errors, notifications, waste and ventilation hints, printer and Spotify states) arrive in the language of each browser; dates and numbers follow its regional format.
- Push notifications (Pushover) and other texts without a browser use the default language of the app. While it is set to **Automatic**, the ioBroker system language (Admin → System settings) is used – English if that is neither German nor English.
- Log messages of HomeApp (in the log of the web instance) are in English.

Further languages can be added to the central language files in the repository – see [Languages](../../README.md#languages) in the project README.

## Usage

- **Overview**: time, weather, system status and notices at a glance.
- **Rooms, lights, climate, energy**: control devices by room or type, history charts.
- **Scenes**: trigger several actions with one tap.
- **Custom dashboards**: arrange widgets freely.
- **Modules**: external modules extend the app, see [MODULES.md](../MODULES.md).
- **Web components**: views that ioBroker adapters bring, as widgets of the custom dashboards (see below).

## Web components of ioBroker adapters

Some adapters bring web components: small views of their own, for example ping (devices), openweathermap (weather), echarts (charts), eventlist (events), fullcalendar (calendar) or flow (energy flow). HomeApp shows them as widgets of the custom dashboards:

1. Edit a custom dashboard and choose **Add widget**. The entry **Web component** lists the components of the installed adapters.
2. A tap on a component places it, and its settings open right away: the settings the adapter describes (instance, datapoint, colours …). Title and frame are HomeApp's own.

How it works:

- The components are loaded from the web instance: their files from `/adapter/<adapter>/…`, React for components written with it from `/lib/esm/react-19.js` (web 9.2 or newer). ioBroker's file permissions apply: the user of the web instance (with authentication off, its default user) must be allowed to read the files of the adapter, otherwise the widget reports that the component could not be loaded.
- Everything a component reads or writes goes through the HomeApp server, with the rights of the ioBroker user: states and objects only as far as the user may read or write them, history only of datapoints the user may read, messages to an instance (`sendTo`) only for administrators and users whose group has the right "sendto". Passwords and secrets in ioBroker objects (encrypted settings of instances, the system secret, certificates, passwords of users) are never passed to a component.
- The components run in the page of HomeApp, without a sandbox, as in Admin and vis: only install adapters you trust.
- While a dashboard is edited, the components take no input.
- The development server (`npm run dev`) has no ioBroker and lists no components.

## Waste collection calendar

HomeApp reminds you of the bins on the evening before and on the collection day. The dates come from your municipality's waste collection calendar – without an ioBroker adapter. Choose the source under **Settings → Waste collection**:

- **Calendar address:** paste the disposal company's iCal/webcal link ("subscribe to calendar") and click **Test**. HomeApp downloads the calendar every 6 hours and keeps the dates in case the internet is down.
- **Upload ICS file:** upload the disposal company's .ics file (at most 900 KB). It does not update by itself – for a new collection schedule upload the new file.

Only one source applies at a time: uploading again or switching to a calendar address deletes all previous dates on **Save** and replaces them with the new source. Until you save, the previous calendar stays active.

### Assignment of the entries

Every disposal company names its dates differently ("Restmülltonne 2-wö.", "RM 14-tägig", "Tour A" …). After testing an address or uploading a file, HomeApp therefore asks under **Assignment of the entries**:

- **Field:** which field of the calendar holds the kind of collection – usually the title (`SUMMARY`), in some calendars the description (`DESCRIPTION`), the category (`CATEGORIES`) or the location (`LOCATION`). Dates without text in this field use the title.
- **Collection per entry:** for every distinct entry HomeApp shows what it recognised automatically. You can assign it to another collection (residual waste, organic waste, paper, packaging/recycling, glass, bulky/electrical waste, hazardous waste, Christmas tree, other) or ignore it if it is no collection (e.g. "recycling centre closed"). Entries that were not recognised are marked.
- **Own name:** optional, e.g. "Residual waste" instead of "RM 14-tägig".

The preview of the next dates shows the result right away; **Save** applies it. Symbol and colour of the bin, the reminder and the choice under **Remind about** follow the assignment.

## Wall tablet and kiosk

Any device with a browser can serve as a wall display. Kiosk mode, night dimming and screensaver are set under **Settings → Display & controls**. These settings – like the interface language – apply only to the device on which they are made, so a wall tablet can run in kiosk mode while your phone uses the regular layout.

For kiosk browsers with a fixed start page (e.g. Fully Kiosk Browser) use the start URL

```text
http(s)://<ioBroker host>:<web port>/homeapp/?kiosk=1
```

Optional parameters: `design=standard|nexus|custom` (overview design) and `effects=low|medium|high` (animation detail), e.g. `/homeapp/?kiosk=1&design=nexus`. The device stores them like a choice made in the settings.

If web requires authentication, sign in once in the tablet's browser. The tablet then switches devices with the rights of that user – a dedicated ioBroker user with only the rights the dashboard needs is a good choice (see [Write permissions](#write-permissions)).

### Install as an app on Android

Over HTTPS, HomeApp can be installed as an app (PWA) that opens in its own window without browser controls: in Chrome open the menu (⋮) and choose **Install app** or **Add to Home screen**, or use the **Install as app** button under **Settings → General & app** when the browser offers it. Over plain HTTP in the home network Chrome only creates a shortcut. To install the full app, enable HTTPS in the web instance with a certificate the device trusts.

### Kiosk agent (Raspberry Pi)

Optionally, the [kiosk agent](../../kiosk-agent/README.md) controls display, presence radar (LD2410), light (BH1750) and CO₂ (SCD41) sensors on a Raspberry Pi. Its installer asks for the **reporting address** that HomeApp shows under **Settings → Kiosk sensors**:

```text
http(s)://<ioBroker host>:<web port>/homeapp/api/kiosk/report?token=…
```

The agent's endpoints are reachable without web login and are protected only by the token in this address – treat it like a password. The Pi must be able to reach the port of the web instance. Wiring, installation and details are described in the [kiosk agent guide](../../kiosk-agent/README.md).

## Security

- HomeApp uses web's login, user permissions and HTTPS settings. Enable HTTPS and authentication in web for access from outside your home network.
- HomeApp only writes datapoints that are part of its configuration (devices, scenes, modules …), and only with the rights of the user logged in at web. Give the users who operate HomeApp only the rights they need (see [Write permissions](#write-permissions)).
- Without authentication in web, everyone who can reach the web port switches with the rights of web's **Default user**. Choose a user with limited rights there or enable authentication.
- The settings of HomeApp are shared: every user who can open HomeApp can also change them.
- Only the camera webhook and the kiosk agent endpoints – each protected by its own token – and the health check (which only answers “ok”) are reachable without login.

## Data and backup

Settings, history and installed modules are stored in the instance data folder (`iobroker-data/homeapp.<n>`, e.g. `iobroker-data/homeapp.0`) and are included in the ioBroker backup.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| Page not found (404) | Is the right web instance selected and running? The state `homeapp.0.info.extension` shows whether HomeApp has been loaded. |
| No messages in the HomeApp log | HomeApp runs inside the web process – its messages appear in the log of the web instance. |
| “HomeApp could not be started … Frontend not built” in the log | The installation was interrupted. Reinstall the adapter or run `npm run build` in the adapter folder. |
| Only sample data / no live values | Under **Settings → Connections & access** the data source must be **Live (ioBroker)** (saved) and the chip must show **Connected**. Check that the web instance is running and that the datapoints mapped under **Settings → Devices** exist – **Check write permissions** lists unknown IDs as “Not found”. |
| “No write permission for this datapoint” when switching | The user logged in at web – or web's **Default user** if web runs without authentication – may not write this datapoint. Run **Check write permissions** in that browser and apply one of the suggested fixes. |
| Lawn mower, PV system or weather station is not found | The manufacturer's ioBroker adapter must be installed and running – **Settings → Help → Data sources & adapters** shows its state. For other manufacturers see [Data sources and adapters](#data-sources-and-adapters). |
| “Cannot install …: 0” during installation | The adapter was installed directly from GitHub or from a “Source code” archive. Install it through the repository (see [Installation](#installation)) or, without internet access, as described under [Without internet access on the ioBroker host](#without-internet-access-on-the-iobroker-host) instead – this also replaces the aborted installation – and restart the web instance afterwards. |
| Automatic discovery or write check not available | Both need live data; they are switched off in demo mode. |
| Wrong language | Interface: **Settings → Display & controls → Interface language** on the affected device. Push notifications: **Settings → General & app → Default language** (with **Automatic**: the ioBroker system language). |
| Kiosk agent does not report | Copy the reporting address again from **Settings → Kiosk sensors** and check that the Pi can reach the web port (protocol `http`/`https` as configured in web). |
| Installation fails on a Raspberry Pi | Building the interface needs a lot of memory; increase swap and install again. |

Please report problems and requests as an [issue on GitHub](https://github.com/sebheider/ioBroker.homeapp/issues).
