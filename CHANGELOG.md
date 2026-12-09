# Changelog

## [Unreleased]

### New
- **German and English interface.** Choose the language per device under Settings → Display & controls and a default for all devices under Settings → General & app; "Automatic" follows the browser. Push notifications use the default language, or the ioBroker system language.
- Messages of the server (errors, notifications, waste and ventilation hints, printer and Spotify states, push notifications) arrive in the language of each browser; dates and numbers follow its regional format.
- All texts live in central language files (`i18n/<language>/`), so further languages can be added without touching the code.

### Changed
- **HomeApp talks to ioBroker directly through the web adapter.** There is no ioBroker address, user or password to enter any more: devices are switched with the rights of the user logged in at the web adapter (or its default user when authentication is off), and "Check write permissions" checks exactly that user.
- Settings → Connections & access now only chooses the data source – live ioBroker data or the demo installation – next to the Surveillance Station. New installations start with live data; existing settings are taken over automatically.
- Requires ioBroker.web 9.5.0 or newer. Log messages are in English.

### Removed
- The standalone server mode (own port, HTTPS, Basic Auth, environment variables) and the old socket connection to ioBroker.

## [0.9.0] – 2026-12-06

- First release as ioBroker.web extension: responsive dashboards, rooms, lights, climate, energy, cameras, weather and kiosk support.
