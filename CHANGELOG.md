# Changelog

## [1.3.0] – 2026-12-10

### Changed
- **Version jump to 1.3.0.** The internal version numbering and the versions on npm did not match: npm already carried the versions 1.1.0, 1.1.1 and 1.2.0 from earlier publishing, while the project counted 0.x internally. An installation of one of those versions would never have been offered 0.x as an update. To make updates go only forward again, the numbering continues at 1.3.0. Functionally 1.3.0 follows 0.11.0 directly.
- **Prepared for the official ioBroker repository.** The adapter title is "HomeApp" (without "ioBroker"), the deprecated `common.title` is gone, `common.compact` is `false` (HomeApp runs inside the web adapter), the release news come in all languages, and the package files are checked against the repository rules with `@iobroker/testing` (`npm run test:package`, also in the CI checks).
- The README describes HomeApp as a standalone app migrated to an ioBroker web extension and notes that it was developed with the help of AI tools; new screenshots in `docs/screenshots`.

## [0.11.0] – 2026-12-10

### New
- **Setup assistant.** On the first start it asks which systems the home has and then guides an administrator through the configuration in the order the sections build on each other: connection, device discovery, rooms, device assignment, scenes, then the chosen features (PV system, weather, lawn mower, ventilation, Surveillance Station and cameras, waste calendar, 3D printer, Spotify, kiosk sensors, notifications) and Pushover last. Every step is the matching settings section and is saved on "Save & continue"; modules not chosen are hidden. It can be restarted any time under Settings → General & app or Help; installations that already have rooms or devices do not open it by themselves.
- **Explanations in the settings.** Every section explains what it is for, of which kind it is (connection, home, feature, this device only, app), what it requires and what builds on it – each with its setup state and a link into the named section. The help shows the recommended setup order. All explanations come from the language files.
- **Which functions need an ioBroker adapter – and which run by themselves.** The setup assistant splits the systems into "From ioBroker – adapter required" (devices, PV system, lawn mower, notifications, ventilation) and "Built into the app – no adapter needed" (weather, cameras, waste calendar, Pushover, 3D printer, Spotify, kiosk sensors) and names the adapter each one needs with the live state of the known adapters. Every settings section shows its data source, and the help has an overview "Where does the data come from?".
- **Waste calendar from an uploaded ICS file.** Besides the calendar address, an .ics file can be uploaded. Only one source applies: uploading again or switching to an address deletes all previous dates on saving and replaces them; until then the previous calendar stays active.
- **Assignment of the waste calendar entries.** Calendars name their dates differently, so after testing an address or uploading a file the settings ask which field holds the kind of collection (title, description, category or location) and which entry is which bin – with the recognised kind as default, an own name, and "ignore" for entries that are no collection. Unrecognised entries are marked; the preview of the next dates follows the assignment before it is saved.

### Fixed
- The open list of drop-down fields was hard to read in the dark design (dark text on a dark background); it now uses the colours of the design in both colour schemes.
- The camera pop-up showed the text key "common.motion" instead of "Motion".

## [0.10.2] – 2026-12-09

### Changed
- **The device discovery goes by the ioBroker standard roles first**, the same way for every adapter. Integration profiles only reserve their composite devices (lawn mower, PV system, heat pump, air conditioner, weather station); the Hue and Homematic code only adds the Hue room scenes and devices without suitable roles. Names come from the channel without adapter suffixes, rooms from room enums, "floor - room - device" names or room words.
- "All lights off" contains lights only; Homematic switch actuators are switches. A switch counts as a light when it is assigned to the function "Light" in ioBroker.
- Settings, the custom start page, modules, the device discovery, the datapoint search and linked accounts can only be changed by ioBroker administrators; other users see the settings read-only and keep operating the home. The webhook and kiosk tokens are only shown to administrators.
- Taking over a discovery again leaves devices that are set up unchanged: discovered devices whose datapoints a device already uses are skipped.
- The project moved to `https://github.com/sebheider/ioBroker.homeapp` (ioBroker naming), so Admin can install HomeApp from its GitHub address again; js-controller derives the adapter name from the repository name. Old addresses, including the repository URL for updates, are redirected.

### Fixed
- The discovery no longer proposes a second blind for the read-only status channel of a blind actuator, and no device for Hue room groups.

### Removed
- Guesses that only fit one home: rooms from things in a name (floor lamp, cupboard, coffee …) and the coffee-machine exception of "All lights off".

## [0.10.1] – 2026-12-09

### Fixed
- Installation without the HomeApp repository: every GitHub release now carries the installable package `iobroker.homeapp-<version>.tgz` with the built interface, and the guide describes the ways that work (`iobroker url iobroker.homeapp`, the npm package address in Admin, the package file). The "Source code" archives and the GitHub project URL could not be installed ("Cannot install …: 0").
- The published package no longer contains the build step, so npm does not list HomeApp among the install scripts waiting for approval.

## [0.10.0] – 2026-12-09

### New
- **German and English interface.** Choose the language per device under Settings → Display & controls and a default for all devices under Settings → General & app; "Automatic" follows the browser. Push notifications use the default language, or the ioBroker system language.
- Messages of the server (errors, notifications, waste and ventilation hints, printer and Spotify states, push notifications) arrive in the language of each browser; dates and numbers follow its regional format.
- All texts live in central language files (`i18n/<language>/`), so further languages can be added without touching the code.
- **Data sources & adapters.** Settings → Help lists the ioBroker adapters the device discovery knows – lawn mower, PV system, heat pump, air conditioner, weather station, lights, Homematic – with the state of their instance and what to do when one is missing. Pages, settings and the device editor name the adapter instance their data comes from, and the discovery names the integrations its proposal is based on.
- Lawn mower, PV system, heat pump, air conditioner and weather station are manufacturer independent: the discovery uses declarative integration profiles (Navimow, E3/DC, Daikin, WeatherMan built in; own profiles in `iobroker-data/homeapp.<n>/profiles`) and finds air conditioners and local weather stations of any adapter through the ioBroker standard roles.
- Lawn mowers of other manufacturers: custom state values (e.g. numeric states) and one shared command datapoint with a value per command. The device editor takes over all datapoints and options of a discovered lawn mower, heat pump or air conditioner with "Search ioBroker".

### Changed
- **HomeApp talks to ioBroker directly through the web adapter.** There is no ioBroker address, user or password to enter any more: devices are switched with the rights of the user logged in at the web adapter (or its default user when authentication is off), and "Check write permissions" checks exactly that user.
- Settings → Connections & access now only chooses the data source – live ioBroker data or the demo installation – next to the Surveillance Station. New installations start with live data; existing settings are taken over automatically.
- Requires ioBroker.web 9.5.0 or newer. Log messages are in English.
- The areas are named generically: "Rasenmäher" (lawn mower) instead of "Mähroboter", "PV-Anlage" (PV system) for the energy system settings; texts no longer assume Navimow.
- Internal: the code is reorganised by area, documented with detailed English comments, formatted consistently (Prettier, checked in CI) and covered by more tests.

### Removed
- The standalone server mode (own port, HTTPS, Basic Auth, environment variables) and the old socket connection to ioBroker.

## [0.9.0] – 2026-12-06

- First release as ioBroker.web extension: responsive dashboards, rooms, lights, climate, energy, cameras, weather and kiosk support.
