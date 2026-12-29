# Attributor Online — desktop (Electron)

A desktop shell for the Attributor Online web app. Its analysis features run
offline: the Rust/WASM engine, d3 and three.js are served locally by the same
Node server that powers attributor.fr — nothing is fetched from a CDN. The
optional Chat node requires a remote WebSocket service.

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
- Internet access only at install time (to `npm install electron`) for the
  offline analysis features; optional remote chat requires network access.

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

A version tag triggers the GitHub Actions workflow, which builds the desktop
packages and attaches them to a GitHub Release:

```sh
git tag v1.0.0
git push origin v1.0.0     # github.com/Deuphro/AttributorOnline
```

That push triggers `.github/workflows/release.yml`, which builds in parallel
on three runners and **attaches the installers to the GitHub Release**:

| OS      | Artifact(s)                                                    |
|---------|----------------------------------------------------------------|
| Windows | `Attributor Online-<ver>-setup-x64.exe` (NSIS installer), `...-portable-x64.exe` |
| macOS   | `Attributor Online-<ver>-<arch>.dmg`, `...-<arch>.zip` (runner architecture) |
| Linux   | `Attributor Online-<ver>-x64.AppImage`, `...-x64.deb`          |

The artifact names are deliberately distinct (`setup` / `portable`) so users
can distinguish the installer from the portable build.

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
(`resources/vendor/`), never from a CDN — the desktop's analysis dependencies
are therefore available offline. Version bumps are deliberate and automated:

```sh
npm run vendor:update                                      # re-download pins
node scripts/update-vendor.mjs d3@7.9.3                    # bump d3 only
node scripts/update-vendor.mjs three@0.161.0               # bump three only
```

The script re-downloads the jsDelivr `+esm` chunks, rewrites their absolute
CDN cross-references into local relative imports, regenerates
`resources/vendor/d3.module.js`, bumps the versions in
`THIRD_PARTY_LICENSES.md`, and smoke-loads the barrel. A new desktop package
picks the files up automatically (they are copied via `extraResources`), keeping
these dependencies available offline.

## Notes / limits

- Electron does not start a local chat WebSocket server (`ENABLE_CHAT=false`).
  The Chat node remains in the app, but its default local endpoint is unavailable;
  configure a remote WebSocket server to use chat. The documentation-backed
  assistant and its knowledge source are therefore not available offline.
- `TOOLS` web tools and the front page are web-only and not packaged.
- If you rerun `desktop.js`-era experiments: the old naive `loadFile()`
  skeleton was replaced by `main.js` — `file://` cannot load the WASM.
- The release workflow currently builds Windows x64, Linux x64 and macOS for
  the runner's native architecture. It does not yet build separate Intel and
  Apple Silicon macOS artifacts in parallel.
