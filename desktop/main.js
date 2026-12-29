/* -------------------------------------------------------------------------
   Attributor Online — desktop shell (Electron)

   WHY AN IN-PROCESS SERVER
   The web app is served by the same Node server as attributor.fr (index.js).
   It needs a real http:// origin: the Rust WASM is fetched via an URL, the
   kernels run in module workers, and /scripts, /data and /XOP paths must
   resolve. file:// cannot give any of that. So this shell:
       1. picks two free ports,
       2. loads index.js in-process with PORT/TOOLS_PORT/HOST/UPLOADS_DIR
          overrides (no external Node runtime, no orphaned child process),
       3. waits for the server to answer, then opens the app in a window.
   The server dies with the shell: nothing stays bound, nothing leaks.
   ------------------------------------------------------------------------- */
const {app, BrowserWindow, dialog} = require("electron")
const http = require("http")
const net = require("net")
const path = require("path")
const fs = require("fs")

// dev: the repository root  |  packaged: <resources>/app (extraResources)
const APP_DIR = app.isPackaged
    ? path.join(process.resourcesPath, "app")
    : path.join(__dirname, "..")

const BACKEND_TIMEOUT_MS = 30000

function getFreePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.unref()
        probe.on("error", reject)
        probe.listen(0, "127.0.0.1", () => {
            const {port} = probe.address()
            probe.close(() => resolve(port))
        })
    })
}

function waitFor(url, timeoutMs) {
    const started = Date.now()
    return new Promise((resolve, reject) => {
        const tick = () => {
            const req = http.get(url, res => {
                res.resume()
                if (res.statusCode && res.statusCode < 500) return resolve()
                retry()
            })
            req.on("error", retry)
            req.setTimeout(2000, () => { req.destroy(); retry() })
        }
        const retry = () => {
            if (Date.now() - started > timeoutMs) {
                return reject(new Error(`server did not answer at ${url} within ${Math.round(timeoutMs / 1000)}s`))
            }
            setTimeout(tick, 250)
        }
        tick()
    })
}

function startBackend(port, toolsPort) {
    /* index.js reads its configuration from the environment at require-time,
       and starts three listeners (app HTTP, tools HTTP, optional chat WS).
       We run it in this process: Electron ships the same Node runtime, so a
       packaged app has no dependency on an installed node binary. */
    const uploads = path.join(app.getPath("userData"), "uploads")
    fs.mkdirSync(path.join(uploads, "outputs"), {recursive: true})

    process.env.HOST = "127.0.0.1"
    process.env.PORT = String(port)
    process.env.TOOLS_PORT = String(toolsPort)  // index.js always binds a tools listener
    process.env.ENABLE_TOOLS = "false"   // the tools site is not part of the desktop app
    process.env.ENABLE_CHAT = "false"    // no local chat service is started; the UI can use a remote one
    process.env.UPLOADS_DIR = uploads

    require(path.join(APP_DIR, "index.js"))
    console.log(`[desktop] local backend started on http://127.0.0.1:${port}`)
}

function createWindow(port) {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        show: false,
        autoHideMenuBar: true,
        backgroundColor: "#101418",
        title: "Attributor Online",
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
        },
    })
    win.once("ready-to-show", () => {
        win.show()
        /* headless smoke test (CI / packaging check):
           ATTRIBUTOR_SMOKE=<path> writes a marker as soon as the page has
           rendered, then quits. A GUI subsystem app has no attached console,
           so a file marker is the only reliable signal. */
        if (process.env.ATTRIBUTOR_SMOKE) {
            try {
                fs.writeFileSync(process.env.ATTRIBUTOR_SMOKE, "SMOKE OK\n")
            } catch (error) {
                console.error("[desktop] smoke marker write failed:", error)
                process.exitCode = 1
            }
            app.quit()
        }
    })
    win.webContents.on("did-fail-load", (_event, code, desc, url) => {
        console.error(`[desktop] did-fail-load ${code} ${desc} (${url})`)
    })
    win.webContents.setWindowOpenHandler(() => ({action: "deny"}))
    win.webContents.on("will-navigate", (event, url) => {
        if (!url.startsWith(`http://127.0.0.1:${port}/`)) event.preventDefault()
    })
    /* devtools in dev (unpackaged), or whenever ATTRIBUTOR_DEV=1 is set */
    if (!app.isPackaged || process.env.ATTRIBUTOR_DEV === "1") {
        win.webContents.openDevTools({mode: "detach"})
    }
    win.loadURL(`http://127.0.0.1:${port}/`)
    return win
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
    app.quit()
} else {
    app.on("second-instance", () => {
        const [win] = BrowserWindow.getAllWindows()
        if (win) {
            if (win.isMinimized()) win.restore()
            win.focus()
        }
    })

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0 && app.serverPort) {
            createWindow(app.serverPort)
        }
    })

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit()
    })

    app.whenReady().then(async () => {
        try {
            const [port, toolsPort] = await Promise.all([getFreePort(), getFreePort()])
            app.serverPort = port
            startBackend(port, toolsPort)
            await waitFor(`http://127.0.0.1:${port}/`, BACKEND_TIMEOUT_MS)
            createWindow(port)
        } catch (error) {
            console.error("[desktop] could not start:", error)
            dialog.showErrorBox(
                "Attributor Online — could not start",
                String((error && error.message) || error),
            )
            app.exit(1)
        }
    })
}
