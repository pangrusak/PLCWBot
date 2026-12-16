function applyBranding(name) {
    if (!name) return;
    document.title = name;
    document.querySelectorAll(".brand-text").forEach((el) => {
        el.textContent = name;
    });
    document.querySelectorAll(".brand-text-upper").forEach((el) => {
        el.textContent = name.toUpperCase();
    });
    document.querySelectorAll(".brand-logo, .quick-brand-logo").forEach((el) => {
        el.alt = `${name} Logo`;
    });
}

const currentAppName = window.orbit?.appName || "Capri";
applyBranding(currentAppName);

if (window.orbit?.getAppConfig) {
    window.orbit.getAppConfig().then((cfg) => {
        if (cfg?.appName) {
            applyBranding(cfg.appName);
        }
    }).catch(() => {});
}

const form = document.querySelector("#command-form");
const input = document.querySelector("#command");
const status = document.querySelector("#status");
const runButton = document.querySelector("#run");
const notepadButton = document.querySelector("#notepad");
const lookScreenButton = document.querySelector("#look-screen");
const answerBox = document.querySelector("#answer");
const settingsForm = document.querySelector("#settings-form");
const apiKeyInput = document.querySelector("#api-key");
const speakToggle = document.querySelector("#speak-toggle");
const saveSettingsButton = document.querySelector("#save-settings");

let busy = false;

function setBusy(value) {
    busy = value;

    runButton.disabled = value;
    notepadButton.disabled = value;
    lookScreenButton.disabled = value;
    input.disabled = value;
}

function showAnswer(text) {
    if (!text) {
        answerBox.hidden = true;
        answerBox.textContent = "";
        return;
    }
    answerBox.hidden = false;
    answerBox.textContent = text;
    // Bring the whole reply into view, scrolling just enough for its last line.
    const overflow = answerBox.getBoundingClientRect().bottom - window.innerHeight + 16;
    if (overflow > 0) {
        window.scrollBy(0, overflow);
    }
}

async function runTask(task) {
    if (busy) return;

    setBusy(true);

    try {
        await task();
    } catch {
        status.textContent =
            "Something went wrong with the desktop connection.";
    } finally {
        await refreshRecentApps();
        setBusy(false);
        input.focus();
    }
}

function looksLikeOpenApp(text) {
    return /^(?:open|launch|start|run)\s+[\p{L}\p{N}]/iu.test(text) && text.length <= 120;
}

function answerCommand(text, options = {}) {
    runTask(async () => {
        showAnswer("");
        status.textContent = options.lookAtScreen
            ? `${currentAppName} is looking at your screen…`
            : `${currentAppName} is thinking…`;

        const result = await window.orbit.ask(text, options);

        if (result.ok) {
            status.textContent = options.lookAtScreen
                ? "Here's what I see."
                : "Answered.";
            showAnswer(result.answer);
        } else {
            status.textContent = result.message;
        }
    });
}

form.addEventListener("submit", (event) => {
    event.preventDefault();

    const text = input.value.trim();

    if (!text || busy) return;

    if (looksLikeOpenApp(text)) {
        runTask(async () => {
            showAnswer("");
            status.textContent = "Understanding your request and checking Windows…";

            const result = await window.orbit.interpretCommand(text);
            status.textContent = result.message;
        });
        return;
    }

    answerCommand(text);
});

notepadButton.addEventListener("click", () => {
    runTask(async () => {
        status.textContent = "Launching Notepad…";

        const result = await window.orbit.openApp("notepad");
        status.textContent = result.message;
    });
});

lookScreenButton.addEventListener("click", () => {
    const question = input.value.trim();

    if (question && !looksLikeOpenApp(question)) {
        answerCommand(question, { lookAtScreen: true });
        return;
    }

    if (question) {
        input.value = "";
    }

    answerCommand("What am I looking at?", { lookAtScreen: true });
});

async function loadSettingsIntoForm() {
    try {
        const settings = await window.orbit.getAISettings();
        if (!settings) return;
        speakToggle.checked = Boolean(settings.speak);
        apiKeyInput.placeholder = settings.hasKey
            ? "Key saved — type a new one to replace it"
            : "nvapi-…";
    } catch {
        // Settings are optional; the form still works with defaults.
    }
}

const settingsPanel = document.querySelector("#settings-panel");

settingsPanel.addEventListener("toggle", () => {
    if (!settingsPanel.open) return;
    // Leave a little breathing room under the form once it opens.
    const overflow = settingsPanel.getBoundingClientRect().bottom - window.innerHeight + 24;
    if (overflow > 0) {
        window.scrollBy(0, overflow);
    }
});

settingsForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const patch = { speak: speakToggle.checked };
    const key = apiKeyInput.value.trim();
    if (key) patch.apiKey = key;

    saveSettingsButton.disabled = true;
    try {
        const result = await window.orbit.saveAISettings(patch);
        if (result.ok) {
            apiKeyInput.value = "";
            status.textContent = key
                ? "Settings saved. New API key stored."
                : "Settings saved.";
            await loadSettingsIntoForm();
        } else {
            status.textContent = result.message || "Couldn't save settings.";
        }
    } catch {
        status.textContent = "Couldn't save settings.";
    } finally {
        saveSettingsButton.disabled = false;
    }
});

loadSettingsIntoForm();

input.focus();

const recentList = document.querySelector("#recent-list");
const recentEmpty = document.querySelector("#recent-empty");

async function refreshRecentApps() {
    try {
        const apps = await window.orbit.getRecentApps();

        recentList.replaceChildren();
        recentEmpty.hidden = apps.length > 0;

        apps.forEach((app, index) => {
            const item = document.createElement("li");
            const number = document.createElement("span");
            const name = document.createElement("span");
            const button = document.createElement("button");

            number.className = "recent-number";
            number.textContent = String(index + 1).padStart(2, "0");

            name.className = "recent-name";
            name.textContent = app.Name;

            button.type = "button";
            button.textContent = "Open again";
            button.setAttribute("aria-label", `Open ${app.Name} again`);

            button.addEventListener("click", () => {
                runTask(async () => {
                    status.textContent = `Looking for ${app.Name}…`;

                    // Uses the existing catalog checks and launch protections.
                    const result = await window.orbit.interpretCommand(
                        `Open ${app.Name}`
                    );

                    status.textContent = result.message;
                });
            });

            item.append(number, name, button);
            recentList.append(item);
        });
    } catch (error) {
        console.warn("Couldn't load recent apps:", error);
    }
}

refreshRecentApps();

let quickLauncherVisible = false;

window.orbit.onQuickMode((enabled) => {
    quickLauncherVisible = enabled;
    document.body.classList.toggle("quick-mode", enabled);

    if (enabled) {
        requestAnimationFrame(() => {
            if (!input.disabled) {
                input.focus();
                input.select();
            }
        });
    }
});

document.querySelector("#quick-expand").addEventListener("click", () => {
    window.orbit.quickLauncherAction("expand");
});

document.querySelector("#quick-hide").addEventListener("click", () => {
    window.orbit.quickLauncherAction("hide");
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && quickLauncherVisible) {
        event.preventDefault();
        window.orbit.quickLauncherAction("hide");
    }
});

window.orbit.onVoiceUpdate((data) => {
    const appName = window.orbit?.appName || "Capri";

    if (data.state === "result") {
        if (busy) {
            status.textContent =
                `${appName} is busy. Finish the current command, then try voice again.`;
            return;
        }

        input.value = data.text;
        input.focus();
        input.select();
        status.textContent = data.message;
        return;
    }

    if (data.state === "auto_run") {
        // High-confidence result — submit immediately without user confirmation
        if (busy) {
            // Fallback: put it in the box so the user can run it manually
            input.value = data.text;
            status.textContent =
                `${appName} is busy. Your command is queued — press Enter when ready.`;
            return;
        }

        input.value = data.text;
        status.textContent = data.message;

        // Route through the same logic as pressing Enter.
        requestAnimationFrame(() => form.requestSubmit());
        return;
    }

    if (data.state === "retry_available") {
        // Show the error plus a "Try again" note in the status bar
        status.textContent =
            (data.message || "Voice input failed.") +
            "  Press Ctrl+Shift+U to try again.";

        // If we got a low-confidence text, still put it in the input
        // so the user can manually correct and press Enter.
        if (data.text) {
            input.value = data.text;
            input.focus();
            input.select();
        }
        return;
    }

    // All other states (starting, listening, error) — just show the message
    status.textContent = data.message;
});