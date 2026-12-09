# External modules for HomeApp

HomeApp supports two types of modules:

| | Built-in modules | External modules |
|---|---|---|
| Examples | Weather, 3D printers, Spotify, lawn mower | Pool, EV charger, irrigation, custom displays |
| Origin | Part of the app | Package uploaded by the administrator |
| Management | Enable/disable only | Install, update, enable, configure, remove |
| Code | Runs on the server and in the app | **No** server-side code; optionally an HTML page in a sandbox |

Both types are managed under **Settings → Modules**. This guide describes the structure of an external module. The machine-readable schema is in [`module.schema.json`](./module.schema.json), and two complete examples are in [`examples/modules/`](../examples/modules/).

---

## Contents

1. [What an external module can and cannot do](#what-an-external-module-can-and-cannot-do)
2. [Package structure](#package-structure)
3. [The `module.json` manifest](#the-modulejson-manifest)
4. [Settings (`settings`)](#settings-settings)
5. [Built-in cards (`cards`)](#built-in-cards-cards)
6. [Custom HTML page (`entry`) and Module SDK](#custom-html-page-entry-and-module-sdk)
7. [Installing, updating and removing](#installing-updating-and-removing)
8. [Security model](#security-model)
9. [Error messages](#error-messages)

---

## What an external module can and cannot do

A module can provide **its own page** (a navigation item at `#ext-<id>`) and/or a **widget** for the customizable home page. It can describe its content in one of two ways:

- **`cards`** – ready-made cards (value, switch, slider, button, text) that the app renders in its own design. A single `module.json` is all you need; no programming is required.
- **`entry`** – a custom HTML page (with CSS, JavaScript, images, fonts). It runs in an isolated sandbox frame and communicates with the app exclusively through the Module SDK.

Datapoints (ioBroker states) are **never** embedded in the module. Instead, the module declares named “slots” (for example, `water` for water temperature), and the administrator maps them to the actual datapoints in their installation under Settings. This allows the same module to work in any ioBroker installation and in demo mode.

**Intentionally unsupported:** running code on the server, creating custom API routes or background services, accessing credentials, other settings or unmapped datapoints, and creating notifications or scenes. For these use cases, create a built-in module by changing the app source code.

---

## Package structure

A package is either:

- a single **`module.json`** (for modules using `cards` only), or
- a **ZIP archive** with `module.json` in its top-level directory and any additional files. A ZIP containing the module directory itself (`pool/module.json`) is also accepted.

```
wallbox.zip
├─ module.json
├─ index.html
├─ app.js
├─ style.css
└─ img/logo.svg
```

Package rules:

- maximum **5 MB** compressed, **20 MB** uncompressed and **200 files**,
- filenames may contain only letters, digits, `.`, `_`, `-` and directory separators (no spaces or `..`),
- allowed file types: `.html .js .css .json .svg .png .jpg .jpeg .gif .webp .ico .woff .woff2 .txt .md`,
- hidden files (`.DS_Store`, etc.) and `__MACOSX/` are ignored; encrypted and ZIP64 archives are rejected.

For example, create a ZIP with `cd wallbox && zip -r ../wallbox.zip .`, or on Windows with `Compress-Archive -Path wallbox\* -DestinationPath wallbox.zip`.

---

## The `module.json` manifest

```json
{
  "$schema": "https://raw.githubusercontent.com/sebheider/ioBroker-HomeApp/main/docs/module.schema.json",
  "manifestVersion": 1,
  "id": "pool",
  "name": "Pool",
  "version": "1.0.0",
  "description": "Water temperature and filter pump",
  "author": "Jane Doe",
  "homepage": "https://example.com/homeapp-pool",
  "icon": "waves",
  "settings": [
    { "key": "water", "type": "datapoint", "label": "Water temperature", "required": true },
    { "key": "pump", "type": "datapoint", "label": "Filter pump", "write": true }
  ],
  "page": {
    "title": "Pool",
    "cards": [
      { "type": "value", "label": "Water", "datapoint": "water", "unit": "°C", "decimals": 1 },
      { "type": "switch", "label": "Filter pump", "datapoint": "pump" }
    ]
  },
  "widget": { "size": [3, 2], "cards": [{ "type": "value", "datapoint": "water", "unit": "°C" }] }
}
```

| Field | Required | Description |
|------|:------:|--------------|
| `manifestVersion` | ✔ | Always `1` (schema version). |
| `id` | ✔ | 2–40 characters, lowercase letters, digits and `-`; must start with a letter. Used as the directory name and part of the route. App names (`weather`, `settings`, `api`, etc.) are reserved. |
| `name` | ✔ | Display name (max. 40 characters). |
| `version` | ✔ | Version number `x.y.z` (optionally with a suffix such as `-beta.1`). |
| `description`, `author`, `homepage` | | Description (300 characters), author (80 characters), project URL (`http(s)://`). |
| `icon` | | Icon name from the app's icon set, e.g. `waves`, `car`, `sun`, `plug`, `droplets`, `thermometer`, `zap`, `flower`, `sprout`, `battery`, `fan`, `lock`. Unknown names display a puzzle piece. |
| `settings` | | Up to 30 [settings](#settings-settings). |
| `page` | ✔¹ | Custom page: optional `title` and **exactly one** of `cards` or `entry`. |
| `widget` | ✔¹ | Home-page widget: `size` (`[width 1–12, height 1–24]` grid cells, default `[4, 3]`) and **exactly one** of `cards` or `entry`. |

¹ At least one of `page` and `widget` is required. Unknown fields are ignored. `$schema` can be set to enable editor validation (for example, in VS Code).

---

## Settings (`settings`)

Each setting appears as an input under *Settings → Modules* and is saved with the other settings.

| `type` | Input | Additional fields |
|--------|---------|--------------------|
| `datapoint` | Datapoint picker (ioBroker) | `write: true` – the module can write (otherwise read-only) |
| `text` | Text field (max. 200 characters) | `default` |
| `number` | Number | `min`, `max`, `step`, `unit`, `default` |
| `boolean` | Toggle | `default` |
| `select` | Dropdown list | `options: [{ "value", "label" }]`, `default` (defaults to the first option) |

Common fields: `key` (required, unique; letters, digits and `_`), `label` (required), `description`, `required`. If a required field is missing, the page and widget display a notice.

---

## Built-in cards (`cards`)

| `type` | Display | Fields |
|--------|---------|--------|
| `value` | Datapoint value (numbers formatted in the regional format of the interface language; `true`/`false` shown as “on”/“off”) | `datapoint`, `label`, `unit`, `decimals` (0–4) |
| `switch` | On/off switch | `datapoint` (with `write: true`), `label` |
| `slider` | Slider | `datapoint` (with `write: true`), `label`, `min` (0), `max` (100), `step` (1), `unit` |
| `button` | Button that writes a fixed value; the datapoint slot name is shown to its left | `datapoint` (with `write: true`), `label` (button text, defaults to “Trigger”), `value` (required), `confirm` (confirmation prompt) |
| `text` | Free-form notice | `text` (required), `label` |

`datapoint` is the `key` of a setting with type `datapoint` – not the datapoint ID.

---

## Custom HTML page (`entry`) and Module SDK

With `"entry": "index.html"`, the app displays a package file in a sandbox frame. The page can include the SDK provided by the app at `../../module-sdk.js`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="style.css">
  <script src="../../module-sdk.js"></script>
</head>
<body>
  <span id="water">–</span> °C
  <button id="pump">Pump</button>
  <script>
    HomeApp.onInit(function (info) {
      // info.view: "page" or "widget", info.settings: other settings, info.theme: "dark" | "light"
    });
    HomeApp.onChange(function (values, changed) {
      document.getElementById('water').textContent = HomeApp.get('water') ?? '–';
    });
    document.getElementById('pump').onclick = function () {
      HomeApp.set('pump', HomeApp.get('pump') !== true).catch(function (err) { alert(err.message); });
    };
  </script>
</body>
</html>
```

| SDK | Description |
|-----|--------------|
| `HomeApp.onInit(fn)` | Calls `fn(info)` after startup and whenever settings or the theme change. `info` contains `module` (`id`, `name`, `version`), `view` (`page`/`widget`), `theme`, `colors`, `settings` (all settings except datapoints), `datapoints` (each slot's `label`, `write`, `mapped`) and `values`. |
| `HomeApp.onChange(fn)` | Calls `fn(values, changedKeys)` whenever a mapped datapoint changes. `values[key]` is `{ val, ts }` or `null`. |
| `HomeApp.get(key)` | Current value of a datapoint slot (`undefined` if unknown). |
| `HomeApp.set(key, value)` | Writes to a slot with `write: true`. Allowed values are text, numbers, `true`/`false` and `null`. Returns a Promise that rejects with an error message if the write is rejected or fails. |
| `HomeApp.settings`, `HomeApp.info` | Most recent settings and init message, respectively. |

Rendering:

- The theme is provided as `data-theme="dark|light"` on `<html>` and through the CSS variables `--homeapp-bg`, `--homeapp-bg2`, `--homeapp-fg`, `--homeapp-muted`, `--homeapp-card`, `--homeapp-line` and `--homeapp-accent`. The frame background is transparent.
- **Pages** grow to fit their content (the SDK reports the height). **Widgets** use the size of their grid cells; the same HTML file can support both using `info.view`.

Sandbox limitations (origin `null`):

- You can load files from the package using `<script src>`, `<link>` and `<img>`, but **`fetch()` or `type="module"` scripts for package files** may not work reliably (they require CORS and, when access control is enabled, credentials). Instead, include data in JS/JSON files using `<script>` or get it through the SDK.
- `localStorage`, cookies, pop-ups, app navigation and access to the app API are blocked.
- Requests to external internet services are possible if those services allow CORS.

### Message protocol

If you do not want to use the SDK, you can communicate directly using the `homeapp-module/1` protocol over `postMessage`. Every message includes `protocol: "homeapp-module/1"`:

| Direction | `type` | Content |
|----------|--------|--------|
| Module → app | `ready` | The page is ready; the app responds with `init`. |
| App → module | `init` | See `HomeApp.onInit`. |
| App → module | `values` | `values`: only the changed slots. |
| Module → app | `set` | `requestId` (number), `key`, `value`. |
| App → module | `result` | `requestId`, `ok`, `error`. |
| Module → app | `resize` | `height` in pixels (pages only). |

---

## Installing, updating and removing

1. Go to *Settings → Modules → External modules → **Install module*** and select the ZIP or `module.json`. The server validates the entire package before installing it and identifies the field when validation fails.
2. The module appears **disabled**. Enable it, enter datapoints and settings, then click **Save**.
3. The page and widget are available on all devices. Add the widget to your home page using *Edit → Widget → External module*.

- **Update:** Install the same module (same `id`) with a higher or any other `version`. The files are replaced, while activation and settings are preserved; settings removed from the new version are deleted. If validation fails, the old version remains active.
- **Remove:** Deletes the module files and its saved settings.
- Packages are stored in the data folder of the HomeApp instance, `iobroker-data/homeapp.<n>/modules/<id>/`, and are therefore included in the ioBroker backup. Module directories copied there manually are loaded when HomeApp starts (for example, after restarting the web instance); invalid modules appear in the list with their error messages.

---

## Security model

- Modules **cannot execute code on the server**. Their HTML pages are served with `Content-Security-Policy: sandbox allow-scripts allow-forms` and displayed in a frame with `sandbox="allow-scripts allow-forms"`. They have their own opaque origin and cannot access the app's storage, session or API.
- The server rejects state-changing requests from sandboxed pages (`Origin: null`) and external websites (`Sec-Fetch-Site: cross-site`), as well as WebSocket connections from those origins.
- A module only receives values for its **mapped** datapoints, addressed by its own slot names without exposing the actual IDs. It can write only to slots declared with `write: true` and mapped to a datapoint by the administrator.
- Module settings are visible to all app users; they are **not** intended for passwords or API keys.
- An HTML page can send the data it receives to internet services. Install modules only from trusted sources and carefully consider which datapoints you map.

---

## Error messages

The messages below are the exact German text currently emitted by the app; English explanations follow each message.

| Message | Cause |
|---------|---------|
| `"manifestVersion" muss 1 sein` (“must be 1”) | The field is missing or the module was written for a newer app version. |
| `"id": "…" ist für die App reserviert` (“is reserved by the app”) | Choose a different `id`. |
| `"page" braucht genau eines von "entry" … oder "cards"` (“requires exactly one of "entry" … or "cards"”) | Both or neither were specified. |
| `Einstellung "…" braucht "write": true` (“setting … requires "write": true”) | `switch`, `slider` and `button` need a writable slot. |
| `Datei "…" fehlt im Paket` (“file … is missing from the package”) | `entry` refers to a file that is not in the ZIP (check letter case). |
| `Dateityp nicht erlaubt` / `Unzulässiger Dateiname` (“file type not allowed” / “invalid filename”) | Remove or rename the file. |
| `module.json fehlt im Paket` (“module.json is missing from the package”) | The file is not in the ZIP's top-level directory. |
| `Das Paket ist größer als 5 MB` (“package is larger than 5 MB”) | Reduce image sizes or remove unnecessary files. |
