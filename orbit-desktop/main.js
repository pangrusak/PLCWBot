const {
    app,
    BrowserWindow,
    ipcMain,
    globalShortcut,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");

function getAppConfig() {
    try {
        delete require.cache[require.resolve("./app-config.json")];
        return require("./app-config.json");
    } catch {
        return { appName: "Capri" };
    }
}

const initialConfig = getAppConfig();
const initialAppName = initialConfig.appName || "Capri";
app.name = initialAppName;

ipcMain.on("get-app-config-sync", (event) => {
    event.returnValue = getAppConfig();
});

ipcMain.handle("get-app-config", async () => {
    return getAppConfig();
});

let window;

const aiModule = require("./ai");
const launcherHooks = {};
require("./app-launcher")(() => window, launcherHooks);
launcherHooks.nvidiaChat = aiModule.nvidiaChat;
launcherHooks.loadSettings = aiModule.loadSettings;

let quickMode = false;
let normalBounds = null;
let normalWasMaximized = false;

function sendQuickMode() {
    if (!window || window.isDestroyed()) return;

    window.webContents.send("quick-mode", quickMode);
}

function showQuickLauncher() {
    if (!window || window.isDestroyed()) return;

    if (!quickMode) {
        normalWasMaximized = window.isMaximized();

        if (window.isMinimized()) {
            window.restore();
        }

        if (normalWasMaximized) {
            window.unmaximize();
        }

        normalBounds = window.getBounds();
        quickMode = true;

        window.setMinimumSize(420, 220);
        window.setSize(680, 260);
        window.center();
    }

    window.setAlwaysOnTop(true);
    window.show();
    window.focus();

    if (window.webContents.isLoading()) {
        window.webContents.once("did-finish-load", sendQuickMode);
    } else {
        sendQuickMode();
    }
}

function restoreFullWindow() {
    if (!window || window.isDestroyed()) return;

    quickMode = false;
    window.setAlwaysOnTop(false);

    window.setMinimumSize(560, 420);

    if (normalBounds) {
        window.setBounds(normalBounds);
    }

    if (normalWasMaximized) {
        window.maximize();
    }

    window.show();
    window.focus();

    sendQuickMode();
}

ipcMain.handle("quick-launcher-height", (event, height) => {
    if (
        !window ||
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !quickMode ||
        typeof height !== "number" ||
        !Number.isFinite(height)
    ) {
        return false;
    }

    const clamped = Math.min(700, Math.max(220, Math.round(height)));

    if (window.getSize()[1] !== clamped) {
        window.setSize(680, clamped);
    }

    return true;
});

ipcMain.on("quick-launcher-action", (event, action) => {
    if (
        !window ||
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame
    ) {
        return;
    }

    if (action === "hide" && quickMode) {
        window.hide();
    }

    if (action === "expand" && quickMode) {
        restoreFullWindow();
    }
});

app.on("will-quit", () => {
    globalShortcut.unregisterAll();
});

function createWindow() {
    const config = getAppConfig();
    const currentName = config.appName || "Capri";
    const iconPath = path.join(__dirname, "logo.png");

    window = new BrowserWindow({
        width: 900,
        height: 720,
        minWidth: 560,
        minHeight: 420,
        backgroundColor: "#101018",
        autoHideMenuBar: true,
        title: currentName,
        icon: fs.existsSync(iconPath) ? iconPath : undefined,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
        show: !process.argv.includes("--background"),
    });

    window.webContents.setWindowOpenHandler(() => ({
        action: "deny",
    }));

    window.webContents.on("will-navigate", (event) => {
        event.preventDefault();
    });

    window.loadFile("index.html");
}

app.whenReady().then(() => {
    aiModule({
        getWindow: () => window,
        getAppNames: launcherHooks.getAppNames,
        openAppByName: launcherHooks.openAppByName,
    });

    createWindow();


    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow();
        }
    });
});

app.on("window-all-closed", () => {
    // App remains running in tray until explicitly quit.
});

require("./desktop-controls")({
    getWindow: () => window,
    showQuickLauncher,
    restoreFullWindow,
    getAppConfig,
});