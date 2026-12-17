const { app, ipcMain, desktopCapturer } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

const NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const DEFAULT_MODEL = "qwen/qwen4-35b-a3b";
const DEFAULT_VISION_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

const SYSTEM_PROMPT = `
You are Capri, a concise desktop voice assistant running on the user's Windows PC.
Answer in plain text, one to three short sentences, suitable for being spoken aloud.
You may call open_app to launch an installed application when the user clearly asks for one.
You may call look_at_screen when the answer depends on what is currently visible on the user's screen.
Never claim to have opened an app or seen the screen unless you called the tool.
`.trim();

const TOOLS = [
    {
        type: "function",
        function: {
            name: "open_app",
            description: "Launch an installed Windows application by name.",
            parameters: {
                type: "object",
                properties: { app: { type: "string" } },
                required: ["app"],
                additionalProperties: false,
            },
        },
    },
    {
        type: "function",
        function: {
            name: "look_at_screen",
            description: "Capture the user's primary screen and look at it before answering.",
            parameters: { type: "object", properties: {}, additionalProperties: false },
        },
    },
];

function settingsPath() {
    return path.join(app.getPath("userData"), "capri-data", "ai-settings.json");
}

async function readJson(file) {
    try {
        return JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
        return null;
    }
}

async function loadDefaults() {
    const defaults = await readJson(path.join(__dirname, "ai-defaults.json"));
    return defaults && typeof defaults === "object" ? defaults : {};
}

async function loadSettings() {
    const [saved, defaults] = await Promise.all([readJson(settingsPath()), loadDefaults()]);
    const s = { ...defaults, ...(saved || {}) };
    return {
        apiKey: (s.apiKey || process.env.NVIDIA_API_KEY || "").trim(),
        model: (s.model || DEFAULT_MODEL).trim(),
        visionModel: (s.visionModel || DEFAULT_VISION_MODEL).trim(),
        speak: s.speak !== false,
    };
}

async function saveSettings(patch) {
    const current = await loadSettings();
    const next = { ...current };
    if (typeof patch.apiKey === "string") next.apiKey = patch.apiKey.trim();
    if (typeof patch.model === "string" && patch.model.trim()) next.model = patch.model.trim();
    if (typeof patch.visionModel === "string" && patch.visionModel.trim()) next.visionModel = patch.visionModel.trim();
    if (typeof patch.speak === "boolean") next.speak = patch.speak;

    const file = settingsPath();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(next, null, 2), "utf8");
    return next;
}

async function nvidiaChat({ apiKey, model, messages, tools, maxTokens = 400 }) {
    const body = {
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0.3,
        stream: false,
    };
    if (tools && tools.length) {
        body.tools = tools;
        body.tool_choice = "auto";
    }

    const response = await fetch(NVIDIA_URL, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify(body),
    });

    if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error(`NVIDIA returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }

    const data = await response.json();
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("NVIDIA returned an empty response.");
    return message;
}

async function captureScreen() {
    const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1600, height: 1000 },
    });
    const source = sources[0];
    if (!source || source.thumbnail.isEmpty()) {
        throw new Error("Couldn't capture the screen.");
    }
    const image = source.thumbnail;
    const size = image.getSize();
    const scaled = size.width > 1280 ? image.resize({ width: 1280 }) : image;
    return `data:image/jpeg;base64,${scaled.toJPEG(78).toString("base64")}`;
}

function speakText(text) {
    if (process.platform !== "win32") return;
    const clean = String(text || "")
        .replace(/[*_`#]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!clean) return;

    const powershell = path.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe"
    );
    const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Speak($env:CAPRI_SAY)
`.trim();
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    const child = spawn(
        powershell,
        ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        {
            windowsHide: true,
            stdio: "ignore",
            env: { ...process.env, CAPRI_SAY: clean.slice(0, 1500) },
        }
    );
    child.on("error", () => {});
}

module.exports = function registerAI({ getWindow, getAppNames, openAppByName }) {
    let busy = false;

    function trusted(event) {
        const win = getWindow();
        return (
            win &&
            !win.isDestroyed() &&
            event.sender === win.webContents &&
            event.senderFrame === win.webContents.mainFrame
        );
    }

    async function askNvidia({ text, lookAtScreen = false }) {
        const settings = await loadSettings();
        if (!settings.apiKey) {
            return { ok: false, message: "Add your NVIDIA API key in Settings first." };
        }

        const appNames = typeof getAppNames === "function" ? await getAppNames().catch(() => []) : [];
        const appHint = appNames.length
            ? `Installed apps (names only): ${appNames.slice(0, 120).join(", ")}.`
            : "";

        async function describeScreen(prompt, note) {
            const imageUrl = await captureScreen();
            const visionMessages = [
                { role: "system", content: SYSTEM_PROMPT },
                {
                    role: "user",
                    content: [
                        { type: "text", text: note ? `${prompt}\n\n(Tool results so far: ${note})` : prompt },
                        { type: "image_url", image_url: { url: imageUrl } },
                    ],
                },
            ];
            // The vision model is a reasoning model: part of the budget goes to
            // hidden reasoning, so a tight cap can finish with an empty answer.
            // Give it room, and retry once with a larger budget if it still
            // comes back empty.
            // The vision model sometimes returns only a preface such as
            // "I'll check your screen to see what's displayed." instead of
            // describing the image; that is not an answer, so retry.
            const isPreface = (value) =>
                value.length < 200 &&
                /^(?:sure[,!.]?\s+)?(?:i'?ll|i will|let me|i'?m going to)?\s*(?:check|look at|see|take a look at|examine)\s+(?:your|the|at your)?\s*(?:screen|screenshot|image)/i.test(value);

            let answer = "";
            const attempts = [
                { maxTokens: 1200, extra: "" },
                { maxTokens: 2000, extra: "" },
                {
                    maxTokens: 2000,
                    extra: "\n\nAnswer directly from the screenshot in the attached image. Do not say you will check or look at it; describe what is actually visible.",
                },
            ];
            for (const attempt of attempts) {
                const visionMessage = await nvidiaChat({
                    apiKey: settings.apiKey,
                    model: settings.visionModel,
                    messages: attempt.extra
                        ? visionMessages.map((m) =>
                              m.role === "user"
                                  ? { ...m, content: [{ type: "text", text: m.content[0].text + attempt.extra }, m.content[1]] }
                                  : m
                          )
                        : visionMessages,
                    maxTokens: attempt.maxTokens,
                });
                answer = (visionMessage.content || "").trim();
                if (answer && !isPreface(answer)) break;
                answer = "";
            }
            if (answer) return { ok: true, answer, kind: "screen" };
            return { ok: false, message: "The AI couldn't describe the screen. Try again." };
        }

        if (lookAtScreen) {
            return describeScreen(
                `${text}\n\nLook at the screenshot and answer the user's question about what is on their screen.`
            );
        }

        const appHintMessage = { role: "system", content: `${SYSTEM_PROMPT}\n${appHint}` };
        const messages = [appHintMessage, { role: "user", content: text }];

        for (let round = 0; round < 3; round++) {
            const message = await nvidiaChat({
                apiKey: settings.apiKey,
                model: settings.model,
                messages,
                tools: TOOLS,
                maxTokens: 400,
            });

            const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
            if (!calls.length) {
                const answer = (message.content || "").trim();
                if (answer) return { ok: true, answer, kind: "answer" };
                return { ok: false, message: "The AI returned an empty answer." };
            }

            messages.push({
                role: "assistant",
                content: message.content || "",
                tool_calls: calls,
            });

            let screenRequested = false;
            for (const call of calls) {
                const name = call.function?.name;
                let args = {};
                try {
                    args = JSON.parse(call.function?.arguments || "{}");
                } catch {
                    args = {};
                }

                if (name === "look_at_screen") {
                    screenRequested = true;
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: "The screenshot is attached as an image in the next message.",
                    });
                } else if (name === "open_app") {
                    const target = String(args.app || "").trim();
                    let result = { ok: false, message: "No app name was given." };
                    if (target && target.length <= 80) {
                        try {
                            result = await openAppByName(target);
                        } catch (error) {
                            result = { ok: false, message: error.message };
                        }
                    }
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify({ ok: result.ok, message: result.message }),
                    });
                } else {
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: JSON.stringify({ ok: false, message: "Unknown tool." }),
                    });
                }
            }

            if (screenRequested) {
                const note = messages
                    .filter((m) => m.role === "tool" && m.content !== "The screenshot is attached as an image in the next message.")
                    .map((m) => m.content)
                    .join("; ");
                return describeScreen(
                    `${text}\n\nLook at the screenshot and answer the user's question about what is on their screen.`,
                    note
                );
            }
        }

        return { ok: false, message: "The AI took too many steps. Try asking again." };
    }

    ipcMain.handle("ai-settings-get", async (event) => {
        if (!trusted(event)) return null;
        const s = await loadSettings();
        return { model: s.model, visionModel: s.visionModel, speak: s.speak, hasKey: Boolean(s.apiKey) };
    });

    ipcMain.handle("ai-settings-save", async (event, patch) => {
        if (!trusted(event) || !patch || typeof patch !== "object") {
            return { ok: false, message: "Request rejected." };
        }
        try {
            const next = await saveSettings(patch);
            return {
                ok: true,
                settings: { model: next.model, visionModel: next.visionModel, speak: next.speak, hasKey: Boolean(next.apiKey) },
            };
        } catch (error) {
            return { ok: false, message: error.message };
        }
    });

    ipcMain.handle("ai-ask", async (event, text, options) => {
        if (!trusted(event)) return { ok: false, message: "Request rejected." };
        if (typeof text !== "string" || !text.trim() || text.length > 500) {
            return { ok: false, message: "Type a question up to 500 characters." };
        }
        if (busy) return { ok: false, message: "Already thinking. Wait a moment." };
        busy = true;
        try {
            const result = await askNvidia({
                text: text.trim(),
                lookAtScreen: Boolean(options && options.lookAtScreen),
            });
            if (result.ok) {
                const settings = await loadSettings();
                if (settings.speak) speakText(result.answer);
            }
            return result;
        } catch (error) {
            const message =
                error.name === "TimeoutError" || error.name === "AbortError"
                    ? "The AI took too long. Try again."
                    : `Couldn't complete the request: ${error.message}`;
            return { ok: false, message };
        } finally {
            busy = false;
        }
    });

    return { askNvidia, speakText, loadSettings };
};

module.exports.nvidiaChat = nvidiaChat;
module.exports.loadSettings = loadSettings;
module.exports.saveSettings = saveSettings;
module.exports.speakText = speakText;
