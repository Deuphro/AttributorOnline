# Attributor Online — desktop (Electron)

A desktop shell for the Attributor Online web app. It runs **fully offline**:
the Rust/WASM engine, d3 and three.js are all served locally by the same Node
server that powers attributor.fr — nothing is fetched from a CDN.

## How it works

```
main.js (Electron main)
   ├─ reserves a free TCP port
   ├─ sets HOST=127.0.0.1 / PORT / UPLOADS_DIR (under userData) …
   ├─ require(../index.js)   ← the exact production server, in-process
   └─ waits for http://127.0.0.1:<port> to answer, then opens the app
```

- `file://` cannot work here: the Rust WASM is fetched by URL, workers are
  module workers, and `/scripts`, `/data`, `/XOP` must resolve over HTTP.
- Running the backend **in the main process** (not as a child) means the
  packaged app has **no dependency on an installed Node runtime**.
- The server dies with the shell: no orphan process, no port left bound.

## Requirements

- Node.js ≥ 18 (only to install the tooling and run the dev shell)
- Internet access only at install time (to `npm install electron`);
  the runtime itself is offline.

## Run (development)

```sh
cd desktop
npm install
npm start
```

`npm start` (unpackaged) opens the DevTools automatically. To package:

```sh
npm run dist          # NSIS installer + portable .exe in desktop/dist/
npm run dist:dir      # just the unpacked app (fast loop)
```

## Releasing (one tag = all three OSes)

The website's **smart download button** reads the GitHub API for the latest
release and offers the right installer to every visitor. Here is how a
release is produced:

```sh
git tag v1.0.0
git push origin v1.0.0     # github.com/Deuphro/AttributorOnline
```

That push triggers `.github/workflows/release.yml`, which builds in parallel
on three runners and **attaches the installers to the GitHub Release**:

| OS      | Artifact(s)                                                    |
|---------|----------------------------------------------------------------|
| Windows | `Attributor Online-<ver>-setup-x64.exe` (NSIS installer), `...-portable-x64.exe` |
| macOS   | `Attributor Online-<ver>-<arch>.dmg` (Intel & Apple Silicon)   |
| Linux   | `Attributor Online-<ver>-x64.AppImage`, `...-x64.deb`          |

The artifact names are deliberately distinct (`setup` / `portable`) so the
download page can target the correct file.

No tag yet? Go to the **Actions** tab → **Run workflow** (the
`workflow_dispatch` trigger) to build all three packages on demand; the files
come back as job artifacts.

## What is included in a package

- `scripts/`, `styles/`, `resources/`, `data/`, `XOP/` (WASM), the msConvert
  binaries in `msConverter/`, and `index.js`.
- Excluded on purpose: `TOOLS/`, `FRONTPAGE/`, `nist/`, `data/testData/`,
  the node test/diag scripts, prototype dirs, and `desktop/` itself.
- `msconvert.exe` runs **natively on Windows** (the production server walks it
  through wine). `.raw` uploads and their outputs go to
  `%APPDATA%/Attributor Online/uploads`.

## Updating the vendored libraries (d3, three)

The web app and the desktop shell both import d3 and three **from local files**
(`resources/vendor/`), never from a CDN — that is what makes the desktop fully
offline. Version bumps are deliberate and automated:

```sh
npm run vendor:update                                      # re-download pins
node scripts/update-vendor.mjs d3@7.9.3                    # bump d3 only
node scripts/update-vendor.mjs three@0.161.0               # bump three only
```

The script re-downloads the jsDelivr `+esm` chunks, rewrites their absolute
CDN cross-references into local relative imports, regenerates
`resources/vendor/d3.module.js`, bumps the versions in
`THIRD_PARTY_LICENSES.md`, and smoke-loads the barrel. A new desktop package
picks the files up automatically (they are copied via `extraResources`).

## Notes / limits

- The collaborative **chat node** needs the public WebSocket room and is
  disabled in the desktop build (`ENABLE_CHAT=false`).
- `TOOLS` web tools and the front page are web-only and not packaged.
- If you rerun `desktop.js`-era experiments: the old naive `loadFile()`
  skeleton was replaced by `main.js` — `file://` cannot load the WASM.
- Packaging currently targets **Windows x64** (`win` in `electron-builder.yml`);
  macOS/Linux targets can be added the same way.
