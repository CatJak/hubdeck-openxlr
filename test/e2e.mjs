// End-to-end test: the plugin against a fake HubDeck (a WebSocket server) and a fake OpenXLR (test/fake-openxlr.mjs).
// It runs a copy of the plugin in a folder of its own, so nothing here touches yours. Run with `npm test`.

import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { WebSocketServer } from "ws";
import { FakeOpenXlr, MODELS, attach, unit, wave } from "./fake-openxlr.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "hubdeck-openxlr-"));
for (const f of ["plugin.js", "openxlr.js", "dial.js"]) copyFileSync(join(root, f), join(work, f));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
}

// ---- the fake HubDeck ----
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise((r) => wss.once("listening", r));
const titles = {};
const images = {};
const states = {};
const leds = {};
let feedback = [];
const logs = [];
let socket;
wss.on("connection", (ws) => {
  ws.on("message", (raw) => {
    const m = JSON.parse(raw);
    if (m.event === "register") {
      assert.equal(m.token, "secret");
      assert.equal(m.plugin, "io.github.catjak.openxlr");
      socket = ws;
    } else if (m.event === "setTitle") titles[m.context] = m.title;
    else if (m.event === "setImage") images[m.context] = m.image && Buffer.from(m.image.split(",")[1], "base64").toString();
    else if (m.event === "setState") states[m.context] = m.state;
    else if (m.event === "setLed") leds[m.context] = m.color;
    else if (m.event === "showFeedback") feedback.push(m);
    else if (m.event === "log") logs.push(m.message);
    else throw new Error(`HubDeck does not know ${m.event}`);
  });
});

const xlr = new FakeOpenXlr(join(work, "run", "openxlr", "control.sock"));
let plugin;
let ended;
async function startPlugin() {
  socket = null;
  for (const seen of [titles, images, states]) for (const context of Object.keys(seen)) delete seen[context]; // what the last one showed
  plugin = spawn(process.execPath, ["plugin.js"], {
    cwd: work,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, XDG_RUNTIME_DIR: join(work, "run"), HUBDECK_PORT: String(wss.address().port), HUBDECK_PLUGIN: "io.github.catjak.openxlr", HUBDECK_TOKEN: "secret" },
  });
  ended = new Promise((r) => plugin.once("exit", r));
  await until(() => socket, "the plugin to register");
}

const onScreen = {};
const event = (name, context, more = {}) => socket.send(JSON.stringify({ event: name, context, action: onScreen[context][0], settings: onScreen[context][1], ...more }));
function appear(controls) {
  for (const [context, control] of Object.entries(controls)) {
    onScreen[context] = control;
    event("willAppear", context);
  }
}
const press = (context) => (event("keyDown", context), event("keyUp", context));
const turn = (context, ticks) => event("dialRotate", context, { ticks });
const slide = (context, value) => event("slide", context, { value });
const title = (context, want, what, ms) => until(() => titles[context] === want, () => `${context} to read ${JSON.stringify(want)} (${what}); it reads ${JSON.stringify(titles[context])}`, ms);
/** The commands sent since the last call, once there are `count` of them. */
async function sent(count, what) {
  await until(() => xlr.commands.length >= count, () => `${count} commands (${what}); got ${JSON.stringify(xlr.commands)}`);
  await sleep(80); // and no more after them
  const got = xlr.commands.splice(0);
  assert.equal(got.length, count, `${what}: ${JSON.stringify(got)}`);
  return got;
}
const find = (id) => xlr.state.mixer.channels.find((c) => c.id === id);
const fakeMix = (id) => xlr.state.mixer.mixes.find((c) => c.id === id);
const tests = [];
const test = (name, run) => tests.push([name, run]);

test("says so while OpenXLR isn't running, and connects when it comes", async () => {
  appear({
    "keys.0": ["channel", { channel: "game" }],
    "keys.1": ["channel", { channel: "xlr 1" }],
    "keys.2": ["mix", { mix: "STREAM" }],
    "keys.3": ["mic", {}],
    "keys.4": ["phantom", {}],
    "keys.5": ["lowimpedance", {}],
    "keys.6": ["profile", { profile: "late night" }],
    "keys.7": ["clip", { clip: "applause" }],
    "keys.8": ["clip", { clip: "Air Horn" }],
    "keys.9": ["channel", { channel: "Gaem" }],
    "keys.10": ["channel", {}],
    "keys.11": ["profile", { profile: "Streaming" }],
    "keys.12": ["mix", { mix: "Monitor A" }],
    "keys.13": ["channel", { channel: "Music" }],
    "knobs.0": ["channel", { channel: "Game", step: "5" }],
    "knobs.1": ["mic", {}],
    "rollers.0": ["headphones", {}],
    "faders.0": ["channel", { channel: "Music" }],
    "faders.1": ["mix", { mix: "stream" }],
    dial: ["channel", { channel: "Voice Chat" }],
  });
  await title("keys.0", "OpenXLR\nnot running", "no daemon");
  await until(() => /not running/.test(images.dial), "the same on the dial");
  press("keys.0");
  await sleep(100);
  await xlr.start();
  await title("keys.0", "Game\n50%", "connected", 6000);
  await until(() => logs.includes("connected to OpenXLR 0.9.10"), "the log line");
  assert.equal(logs.filter((l) => l.startsWith("no connection")).length, 1, "logged once, not at every try");
});

test("shows what each control is", async () => {
  await title("keys.1", "XLR 1\n100%", "a microphone muted only in the monitor mixes is not muted");
  await title("keys.2", "Stream\n100%", "a mix, in any case");
  await title("keys.3", "Mic\n40 dB", "the gain");
  await title("keys.4", "48V\noff", "48V");
  await title("keys.5", "Low impedance\noff", "low impedance");
  await title("keys.6", "Late night", "a profile");
  await title("keys.8", "Air Horn", "a clip");
  await title("keys.9", "No channel\nGaem", "a name that isn't there");
  await title("keys.10", "Set a\nchannel", "no name");
  await until(() => /Voice Chat.*100%/.test(images.dial), "the dial's picture");
  assert.equal(titles.dial, "");
  assert.equal(states["keys.6"], false);
  assert.equal(states["keys.11"], true, "the active profile is on");
  assert.deepEqual(leds, {}, "nothing is muted, so no light is taken");
  assert.equal(xlr.commands.length, 0, "showing sends nothing");
});

test("a knob turns a channel's volume and shows it on the dial", async () => {
  feedback = [];
  turn("knobs.0", 2);
  assert.deepEqual(await sent(1, "one turn"), [{ cmd: "setChannelVolume", channel: "game", value: 0.6 }]);
  assert.deepEqual(feedback, [{ event: "showFeedback", value: 0.6, caption: "Game 60%" }]);
  await title("keys.0", "Game\n60%", "the key of the same channel follows");
  turn("knobs.0", -99);
  assert.equal((await sent(1, "down to the end"))[0].value, 0);
  turn("knobs.0", 10);
  await sent(1, "back up");
  await title("keys.0", "Game\n50%", "back");
});

test("a fast turn counts every tick but sends only the latest value", async () => {
  xlr.delay = 100;
  for (let i = 0; i < 10; i++) turn("knobs.0", 1);
  await title("keys.0", "Game\n100%", "shown at once, before OpenXLR has answered", 90);
  await sleep(350);
  xlr.delay = 0;
  const values = xlr.commands.splice(0).map((c) => c.value);
  assert.ok(values.length <= 2, `at most the first and the last: ${values}`);
  assert.equal(values.at(-1), 1);
  assert.equal(find("game").volume, 1);
  xlr.change((s) => (find("game").volume = 0.5));
  await title("keys.0", "Game\n50%", "a change made in OpenXLR shows");
});

test("a state from before a change that arrives after its answer turns nothing back", async () => {
  // OpenXLR 0.9.10 does this while several things change at once
  xlr.stale = 120;
  turn("knobs.1", 30);
  await sent(1, "up");
  assert.equal(titles["keys.3"], "Mic\n70 dB", "not back to what it was");
  turn("knobs.1", -1);
  assert.equal((await sent(1, "one down"))[0].value, 69, "counted from where it is");
  press("knobs.1");
  await sent(1, "mute");
  press("knobs.1");
  assert.equal((await sent(1, "open again"))[0].value, false);
  await sleep(150);
  xlr.stale = 0;
  xlr.change((s) => (s.state.gainDb = 40));
  await title("keys.3", "Mic\n40 dB", "a change made elsewhere shows all the same");
});

test("a fader sets the level it stands at", async () => {
  slide("faders.0", 33);
  assert.deepEqual(await sent(1, "a slide"), [{ cmd: "setChannelVolume", channel: "music", value: 0.33 }]);
  slide("faders.1", 0);
  assert.deepEqual(await sent(1, "a mix at the bottom"), [{ cmd: "setMixVolume", mix: "stream", value: 0 }]);
  slide("faders.1", 100);
  await sent(1, "and at the top");
});

test("muting a microphone's channel and opening it keeps it out of the headphones", async () => {
  press("keys.1");
  const mutes = await sent(5, "mute");
  assert.ok(mutes.every((c) => c.cmd === "setChannelMuted" && c.channel === "xlr1" && c.value === true));
  await title("keys.1", "XLR 1\nMuted", "muted");
  assert.equal(states["keys.1"], true);
  press("keys.1");
  await sent(5, "open");
  await title("keys.1", "XLR 1\n100%", "open");
  assert.deepEqual(find("xlr1").mutedIn, ["monitor", "monitor2"], "as it was before");
});

test("a channel muted somewhere else opens everywhere, a microphone not in the monitor mixes", async () => {
  const all = ["monitor", "monitor2", "stream", "chat", "auxout"];
  // as a plugin that never muted them: start it again without its notes
  plugin.kill();
  await ended;
  rmSync(join(work, "mutes.json"));
  xlr.change(() => {
    find("xlr1").mutedIn = [...all];
    find("game").mutedIn = [...all];
  });
  await startPlugin();
  for (const context of Object.keys(onScreen)) event("willAppear", context);
  await title("keys.1", "XLR 1\nMuted", "muted elsewhere");
  press("keys.1");
  press("keys.0");
  await sent(10, "both open");
  assert.deepEqual(find("xlr1").mutedIn, ["monitor", "monitor2"]);
  assert.deepEqual(find("game").mutedIn, []);
});

test("what was muted before survives a restart", async () => {
  press("keys.13");
  await sent(5, "mute music, which was already muted in Stream");
  assert.deepEqual(JSON.parse(readFileSync(join(work, "mutes.json"), "utf8")).music, ["stream"]);
  plugin.kill();
  await ended;
  await startPlugin();
  for (const context of Object.keys(onScreen)) event("willAppear", context);
  await title("keys.13", "Music\nMuted", "still muted");
  press("keys.13");
  await sent(5, "open music");
  assert.deepEqual(find("music").mutedIn, ["stream"], "not let into the stream");
});

test("quick presses end where the last one says", async () => {
  xlr.delay = 40;
  press("keys.13");
  // the mutes go through one mix after the other: press again halfway
  await until(() => find("music").mutedIn.length === 3, "some of the mutes");
  press("keys.13");
  press("keys.13");
  await sleep(700);
  xlr.delay = 0;
  assert.equal(find("music").mutedIn.length, 5, "three presses: muted");
  xlr.commands.splice(0);
  press("keys.13");
  await sent(5, "open");
  assert.deepEqual(find("music").mutedIn, ["stream"], "the quick presses did not spoil what was noted");
});

test("the light of a muted knob or fader is red, and given back", async () => {
  press("knobs.0");
  await sent(5, "mute by knob");
  assert.equal(leds["knobs.0"], "#ff0000");
  assert.equal(feedback.at(-1).caption, "Game muted");
  xlr.change(() => (find("music").mutedIn = ["monitor", "monitor2", "stream", "chat", "auxout"]));
  await until(() => leds["faders.0"] === "#ff0000", "the fader's light");
  event("willDisappear", "faders.0");
  await until(() => leds["faders.0"] === null, "the light given back when the fader leaves");
  press("knobs.0");
  await sent(5, "open by knob");
  assert.equal(leds["knobs.0"], null);
  xlr.change(() => (find("music").mutedIn = []));
  event("willAppear", "faders.0");
});

test("a mix mutes, and a paused monitor mix counts as muted", async () => {
  press("keys.2");
  assert.deepEqual(await sent(1, "mute"), [{ cmd: "setMixMuted", mix: "stream", value: true }]);
  await title("keys.2", "Stream\nMuted", "muted");
  assert.equal(leds["faders.1"], "#ff0000", "the fader of the same mix");
  press("keys.2");
  await sent(1, "open");
  xlr.change((s) => (s.mixer.monitorMuted = true));
  await title("keys.12", "Monitor A\nMuted", "monitoring paused");
  assert.equal(titles["keys.2"], "Stream\n100%", "that is only for monitor mixes");
  press("keys.12");
  assert.deepEqual(await sent(1, "resume"), [{ cmd: "setMixMuted", mix: "monitor", value: false }]);
  await title("keys.12", "Monitor A\n100%", "resumed");
});

test("a monitor mix over 100% is turned down from where it is, never dropped to 100% by turning up", async () => {
  onScreen["knobs.2"] = ["mix", { mix: "monitor" }];
  event("willAppear", "knobs.2");
  xlr.change(() => (fakeMix("monitor").volume = 1.2));
  await title("keys.12", "Monitor A\n120%", "raised in OpenXLR");
  turn("knobs.2", 1);
  assert.equal((await sent(1, "up"))[0].value, 1.2);
  turn("knobs.2", -1);
  assert.equal((await sent(1, "down"))[0].value, 1.18);
  xlr.change(() => (fakeMix("monitor").volume = 1));
});

test("the microphone's gain and mute, and the headphones", async () => {
  turn("knobs.1", 3);
  assert.deepEqual(await sent(1, "gain"), [{ cmd: "set", control: "gain", value: 43 }]);
  turn("knobs.1", 99);
  assert.equal((await sent(1, "gain at its end"))[0].value, 75);
  press("knobs.1");
  assert.deepEqual(await sent(1, "mute"), [{ cmd: "set", control: "mute", value: true }]);
  await title("keys.3", "Mic\nMuted", "muted");
  assert.equal(leds["knobs.1"], "#ff0000");
  press("keys.3");
  await sent(1, "open");
  feedback = [];
  turn("rollers.0", 5);
  assert.deepEqual(await sent(1, "headphones"), [{ cmd: "set", control: "hpVolumeDb", value: -24 }]);
  assert.equal(feedback[0].caption, "Headphones 60%");
});

test("48V needs a second press within three seconds", async () => {
  press("keys.4");
  await title("keys.4", "Press again\nfor 48V on", "armed");
  await sent(0, "nothing yet");
  await title("keys.4", "48V\noff", "too late", 4000);
  press("keys.4");
  await title("keys.4", "Press again\nfor 48V on", "armed again");
  press("keys.4");
  assert.deepEqual(await sent(1, "on"), [{ cmd: "set", control: "phantom", value: true }]);
  await title("keys.4", "48V\non", "on");
  assert.equal(states["keys.4"], true);
  press("keys.4");
  await title("keys.4", "Press again\nfor 48V off", "off asks too");
  press("keys.4");
  await sent(1, "off");
});

test("low impedance, profiles and clips", async () => {
  press("keys.5");
  assert.deepEqual(await sent(1, "low impedance"), [{ cmd: "set", control: "lowImpedance", value: true }]);
  await title("keys.5", "Low impedance\non", "on");
  press("keys.6");
  assert.deepEqual(await sent(1, "profile"), [{ cmd: "loadProfile", name: "Late night" }]);
  await until(() => states["keys.6"] && !states["keys.11"], "the other profile to be on");
  press("keys.7");
  assert.deepEqual(await sent(1, "a clip"), [{ cmd: "playClip", clip: "applause" }]);
  await until(() => states["keys.7"], "the clip to show it plays");
  xlr.change((s) => (s.mixer.soundboard.clips[0].playing = false));
  await until(() => !states["keys.7"], "and that it ended");
});

test("a clip set to play while held stops at the release, or when its key leaves the screen", async () => {
  event("keyDown", "keys.8");
  assert.deepEqual(await sent(1, "down"), [{ cmd: "playClip", clip: "horn" }]);
  event("keyUp", "keys.8");
  assert.deepEqual(await sent(1, "up"), [{ cmd: "releaseClip", clip: "horn" }]);
  event("keyDown", "keys.8");
  await sent(1, "down again");
  event("willDisappear", "keys.8");
  assert.deepEqual(await sent(1, "the page changed"), [{ cmd: "releaseClip", clip: "horn" }]);
  event("willAppear", "keys.8");
  // HubDeck sends only the release when the key also has a hold or double press of its own
  event("keyUp", "keys.8");
  assert.deepEqual(await sent(1, "a press with nothing to release"), [{ cmd: "playClip", clip: "horn", mode: "toggle" }]);
});

test("a soundboard that is off says so", async () => {
  xlr.change((s) => (s.mixer.soundboard.enabled = false));
  await title("keys.7", "Soundboard\nis off", "off");
  press("keys.7");
  await sent(0, "nothing to play");
});

test("the dial: volume, mute, and its own messages", async () => {
  turn("dial", -10);
  assert.deepEqual(await sent(1, "turn"), [{ cmd: "setChannelVolume", channel: "voicechat", value: 0.8 }]);
  assert.match(images.dial, /80%/);
  feedback = [];
  press("dial");
  await sent(5, "press");
  assert.match(images.dial, /MUTED/);
  assert.deepEqual(feedback, [], "the dial shows it itself");
  press("dial");
  await sent(5, "press again");
  assert.doesNotMatch(images.dial, /MUTED/);
  // one action after another on the same screen
  event("willDisappear", "dial");
  onScreen.dial = ["profile", { profile: "Streaming" }];
  event("willAppear", "dial");
  await title("dial", "Streaming", "a profile on the dial has a title, no picture");
  event("willDisappear", "dial");
  onScreen.dial = ["mix", { mix: "nope" }];
  event("willAppear", "dial");
  await until(() => /No mix/.test(images.dial), "a problem on the dial");
});

test("a refusal and a silent OpenXLR both show, and the real value comes back", async () => {
  xlr.refuse = "the gain is locked";
  turn("knobs.1", -5);
  await title("keys.3", "Mic\n75 dB", "back to what it is");
  await until(() => feedback.at(-1)?.caption === "OpenXLR refused", "the refusal on the dial");
  assert.ok(logs.some((l) => l.includes("the gain is locked")), "the reason in the log");
  xlr.refuse = null;
  xlr.commands.splice(0);
  xlr.answers = false;
  press("keys.0");
  await title("keys.0", "OpenXLR didn't\nanswer", "no answer", 6000);
  await title("keys.0", "Game\n50%", "and back", 4000);
  xlr.answers = true;
  xlr.commands.splice(0);
});

// ---- other hardware than a first-generation Wave XLR ----

const HARDWARE = {
  "keys.20": ["mic", {}],
  "keys.21": ["mic", { input: "2" }],
  "keys.22": ["phantom", {}],
  "keys.23": ["phantom", { input: "2" }],
  "keys.24": ["lowimpedance", {}],
  "knobs.4": ["mic", { input: "2", interface: "" }],
  "rollers.4": ["headphones", { output: "1" }],
  "rollers.5": ["headphones", { output: "2" }],
};
const showing = (controls) => appear(controls);
const hiding = (controls) => Object.keys(controls).forEach((context) => event("willDisappear", context));

test("every interface OpenXLR supports: what it has works, what it lacks is said", async () => {
  showing(HARDWARE);
  for (const { name, capabilities: c } of MODELS) {
    xlr.change((s) => attach(s, unit(name, "1-1")));
    const pro = c.xlrInputs === 2;
    const mic = pro ? "Mic 1" : "Mic";
    await title("keys.20", `${mic}\n10 dB`, name);
    turn("knobs.1", 99);
    assert.deepEqual(await sent(1, name), [{ cmd: "set", control: "gain", value: c.gainMaxDb }]);
    await title("keys.20", `${mic}\n${c.gainMaxDb} dB`, name);
    assert.equal(titles["keys.21"], pro ? "Mic 2\n20 dB" : "No input 2\non this device", name);
    assert.equal(titles["keys.22"], !c.phantom ? "No 48V\non this device" : pro ? "48V 1\noff" : "48V\noff", name);
    assert.equal(titles["keys.23"], !c.phantom ? "No 48V\non this device" : pro ? "48V 2\noff" : "No input 2\non this device", name);
    assert.equal(titles["keys.24"], c.lowImpedance ? "Low impedance\noff" : "No low impedance\non this device", name);
    assert.equal(titles["rollers.4"], pro ? "Headphones 1\n50%" : "Headphones\n50%", name);
    assert.equal(titles["rollers.5"], pro ? "Headphones 2\n50%" : "No headphones 2\non this device", name);
  }
});

test("the second input and the second headphones of a Wave XLR Pro", async () => {
  xlr.change((s) => attach(s, unit("Wave XLR Pro", "1-1")));
  await title("keys.21", "Mic 2\n20 dB", "input 2");
  xlr.delay = 50;
  turn("knobs.4", 5);
  await title("keys.21", "Mic 2\n25 dB", "shown at once", 45);
  assert.equal(titles["keys.20"], "Mic 1\n10 dB", "input 1 stays");
  assert.deepEqual(await sent(1, "gain 2"), [{ cmd: "set", control: "gain2", value: 25 }]);
  xlr.delay = 0;
  press("knobs.4");
  assert.deepEqual(await sent(1, "mute 2"), [{ cmd: "set", control: "mute2", value: true }]);
  await title("keys.21", "Mic 2\nMuted", "muted");
  assert.equal(titles["keys.20"], "Mic 1\n10 dB");
  assert.equal(leds["knobs.4"], "#ff0000");
  press("keys.21");
  await sent(1, "open 2");
  turn("rollers.5", 5);
  assert.deepEqual(await sent(1, "headphones 2"), [{ cmd: "set", control: "hp2VolumeDb", value: -24 }]);
  assert.equal(titles["rollers.4"], "Headphones 1\n50%", "headphones 1 stay");
  press("keys.23");
  await title("keys.23", "Press again\nfor 48V 2 on", "armed");
  press("keys.23");
  assert.deepEqual(await sent(1, "48V 2"), [{ cmd: "set", control: "phantom2", value: true }]);
});

test("a Wave XLR Pro's wait after 48V is counted down, and a press then sends nothing", async () => {
  const settle = (seconds) => xlr.change(({ state }) => Object.assign(state, { mute2: seconds > 0, phantomSettling2: seconds > 0, phantomSettleSeconds2: seconds }));
  event("willDisappear", "dial");
  appear({ dial: ["mic", { input: "2" }] });
  settle(13);
  await title("keys.21", "Mic 2\n48V: 13 s", "the microphone");
  await title("keys.23", "48V 2\non, wait 13 s", "48V");
  await until(() => /MUTED.*48V: 13 s/.test(images.dial), "the dial");
  assert.equal(titles["keys.20"], "Mic 1\n10 dB", "the other input");
  settle(12);
  await title("keys.21", "Mic 2\n48V: 12 s", "a second later");
  press("keys.21");
  await title("keys.21", "48V settling\nwait 12 s", "a press says why");
  await sent(0, "an unmute the interface would not take");
  settle(0);
  await title("keys.21", "Mic 2\n25 dB", "open again", 4000);
  await title("keys.23", "48V 2\non", "done");
  // OpenXLR counts on every model, but only the Pro holds its microphone
  xlr.change((s) => (attach(s, unit("Wave XLR", "1-1")), Object.assign(s.state, { phantom: true, mute: true, phantomSettling: true, phantomSettleSeconds: 9 })));
  await title("keys.20", "Mic\nMuted", "simply muted");
  await title("keys.22", "48V\non", "simply on");
  press("keys.20");
  assert.deepEqual(await sent(1, "unmute"), [{ cmd: "set", control: "mute", value: false }]);
  hiding(HARDWARE);
});

test("several interfaces at once: each control works on the one it names", async () => {
  const second = unit("Wave:3", "1-6", { enabled: true, connected: true });
  const spare = unit("Wave XLR MK.2", "1-7");
  const one = unit("XLR Dock", "1-8", { enabled: true, connected: true });
  const two = unit("XLR Dock", "1-9", { enabled: true, connected: true });
  xlr.change((s) => attach(s, unit("Wave XLR", "1-1"), second, spare, one, two));
  const controls = {
    "keys.20": ["mic", {}],
    "keys.21": ["mic", { interface: "wave:3" }],
    "knobs.4": ["mic", { interface: "Elgato Wave:3 (1-6)" }],
    "rollers.4": ["headphones", { interface: "Wave:3" }],
    "keys.22": ["phantom", { interface: "Wave:3" }],
    "keys.23": ["mic", { interface: "Wave XLR MK.2" }],
    "keys.24": ["mic", { interface: "Yeti" }],
    "keys.25": ["mic", { interface: "XLR Dock" }],
    "knobs.5": ["mic", { interface: "1-9" }],
    "keys.26": ["lowimpedance", { interface: "1-9" }],
    "keys.27": ["mic", { interface: "Wave XLR" }],
    "keys.28": ["phantom", { interface: "1-9" }],
  };
  showing(controls);
  await title("keys.21", "Wave:3\n10 dB", "by its model");
  await title("keys.20", "Mic\n10 dB", "blank: the main one");
  await title("keys.22", "No 48V\non this device", "what that one lacks");
  await title("keys.23", "Interface not\nused in OpenXLR", "attached only");
  await title("keys.24", "No interface\nYeti", "not there");
  await title("keys.25", "2 are called\nXLR Dock", "two of a kind");
  await title("keys.27", "Wave XLR\n10 dB", "the main one by name, though others' names hold it too");
  turn("knobs.4", 50);
  assert.deepEqual(await sent(1, "its gain"), [{ cmd: "setWaveControl", device: second.id, control: "gain", value: 40 }]);
  await title("keys.21", "Wave:3\n40 dB", "at its own end");
  assert.equal(titles["keys.20"], "Mic\n10 dB", "the main one stays");
  press("knobs.4");
  assert.deepEqual(await sent(1, "its mute"), [{ cmd: "setWaveControl", device: second.id, control: "mute", value: true }]);
  await title("keys.21", "Wave:3\nMuted", "muted");
  feedback = [];
  turn("rollers.4", 5);
  assert.deepEqual(await sent(1, "its headphones"), [{ cmd: "setWaveControl", device: second.id, control: "hpVolumeDb", value: -24 }]);
  assert.equal(feedback[0].caption, "Phones Wave:3 60%");
  turn("knobs.5", 1);
  assert.deepEqual(await sent(1, "one of two by its port"), [{ cmd: "setWaveControl", device: two.id, control: "gain", value: 11 }]);
  press("keys.26");
  assert.deepEqual(await sent(1, "its low impedance"), [{ cmd: "setWaveControl", device: two.id, control: "lowImpedance", value: true }]);
  press("keys.28");
  await title("keys.28", "Press again\nfor 48V on", "48V asks there too");
  press("keys.28");
  assert.deepEqual(await sent(1, "its 48V"), [{ cmd: "setWaveControl", device: two.id, control: "phantom", value: true }]);
  press("keys.27");
  assert.deepEqual(await sent(1, "the main one by name"), [{ cmd: "set", control: "mute", value: true }]);
  press("keys.23");
  await sent(0, "nothing to one that isn't used");
  xlr.change(() => Object.assign(second, { connected: false, state: null }));
  await title("keys.21", "No audio\ninterface", "unplugged");
  hiding(controls);
});

test("the microphone behind a channel: another brand's, or an interface's", async () => {
  const mic = (id, name, more) => ({ ...find("xlr1"), id, name, mutedIn: [], captureSource: `alsa_input.${id}`, ...more });
  const second = unit("Wave:3", "1-6", { enabled: true, connected: true });
  const spare = unit("Wave:1", "1-7");
  xlr.change((s) => {
    attach(s, unit("Wave XLR Pro", "1-1"), second, spare);
    s.mixer.channels.push(
      mic("yeti", "Podcast Mic", { captureGain: { gainDb: 12.4, minDb: -60, maxDb: 10.5, hardware: false, muted: false } }),
      mic("brio", "Webcam", { captureGain: { gainDb: 36, minDb: 18, maxDb: 54, hardware: true } }),
      mic("gone", "Old Mic", {}),
      mic("desk", "Desk", { unitInput: { unit: second.id, input: 1, primary: false } }),
      mic("guest", "Guest", { unitInput: { unit: "0fd9:00b4@1-1", input: 2, primary: true } }),
      mic("spare", "Spare", { binding: { kind: "source", unit: spare.id } }),
      mic("copy", "Copy", { captureConnected: true, binding: { kind: "source", unit: "0fd9:00b4@1-1" } }),
    );
    find("yeti").captureGain.gainDb = -3.4;
  });
  const controls = {
    "keys.20": ["mic", { channel: "podcast mic" }],
    "knobs.4": ["mic", { channel: "Podcast Mic" }],
    "knobs.5": ["mic", { channel: "Webcam", step: "3" }],
    "keys.21": ["mic", { channel: "Old Mic" }],
    "keys.22": ["mic", { channel: "Desk" }],
    "keys.23": ["mic", { channel: "Guest", input: "1", interface: "Wave:3" }],
    "keys.24": ["mic", { channel: "Spare" }],
    "keys.25": ["mic", { channel: "Game" }],
    "keys.26": ["mic", { channel: "Nobody" }],
    "keys.27": ["mic", { channel: "Copy" }],
  };
  showing(controls);
  await title("keys.20", "Podcast Mic\n-3 dB", "its gain can be under 0");
  await title("keys.21", "Old Mic\nnot connected", "unplugged");
  await title("keys.22", "Desk\n10 dB", "a second interface's input");
  await title("keys.23", "Guest\n20 dB", "the channel decides, not the other settings");
  await title("keys.24", "Interface not\nused in OpenXLR", "on an interface that isn't used");
  await title("keys.25", "No mic gain\non Game", "an application");
  await title("keys.26", "No channel\nNobody", "no such channel");
  await title("keys.27", "No mic gain\non Copy", "a second channel on an input: the first one has its gain");
  feedback = [];
  turn("knobs.4", 1);
  assert.deepEqual(await sent(1, "up"), [{ cmd: "setCaptureGain", channel: "yeti", value: -2 }]);
  assert.equal(feedback[0].caption, "Podcast Mic -2 dB");
  assert.ok(Math.abs(feedback[0].value - 58 / 70.5) < 0.001, "the gauge goes from its lowest to its highest");
  turn("knobs.4", 99);
  assert.deepEqual(await sent(1, "to the end"), [{ cmd: "setCaptureGain", channel: "yeti", value: 10.5 }]);
  press("keys.20");
  assert.deepEqual(await sent(1, "mute"), [{ cmd: "setCaptureMuted", channel: "yeti", value: true }]);
  await title("keys.20", "Podcast Mic\nMuted", "muted");
  assert.equal(leds["knobs.4"], "#ff0000");
  turn("knobs.5", -9);
  assert.deepEqual(await sent(1, "down to its lowest"), [{ cmd: "setCaptureGain", channel: "brio", value: 18 }]);
  press("knobs.5");
  await sent(0, "an OpenXLR that reports no mute has none to switch");
  press("keys.22");
  assert.deepEqual(await sent(1, "that interface's own mute"), [{ cmd: "setWaveControl", device: second.id, control: "mute", value: true }]);
  press("keys.23");
  assert.deepEqual(await sent(1, "input 2 of the main one"), [{ cmd: "set", control: "mute2", value: true }]);
  hiding(controls);
  xlr.change((s) => {
    s.mixer.channels = s.mixer.channels.filter((c) => !c.captureSource);
    const { connected, capabilities, state } = wave();
    Object.assign(s, { connected, capabilities, state, waveInterfaces: undefined });
  });
});

test("without the interface the mixer goes on; without the mixer the interface does", async () => {
  xlr.change((s) => Object.assign(s, { connected: false, state: undefined, capabilities: undefined }));
  await title("keys.3", "No audio\ninterface", "unplugged");
  await title("keys.4", "No audio\ninterface", "48V too");
  assert.equal(titles["keys.0"], "Game\n50%");
  turn("knobs.1", 1);
  await sent(0, "nothing to turn");
  const mixer = xlr.state.mixer;
  xlr.change((s) => Object.assign(s, { mixer: undefined, connected: true, capabilities: { gain: true }, state: { gainDb: 10 } }));
  await title("keys.0", "Mixer\nnot ready", "no mixer");
  await title("keys.3", "Mic\n10 dB", "plugged in");
  await title("keys.4", "No 48V\non this device", "a device without it");
  xlr.change((s) => (s.mixer = mixer));
});

test("OpenXLR stopping and starting again", async () => {
  xlr.change(() => (fakeMix("stream").muted = true));
  await until(() => leds["faders.1"] === "#ff0000", "a light on");
  await xlr.stop();
  await title("keys.0", "OpenXLR\nnot running", "stopped");
  assert.equal(leds["faders.1"], null, "no light for what is not known");
  await xlr.start();
  await title("keys.0", "Game\n50%", "back", 6000);
  await until(() => leds["faders.1"] === "#ff0000", "and the light");
});

test("a state larger than one frame's short length and split across frames is read", async () => {
  xlr.change((s) => (s.padding = "x".repeat(200_000)));
  xlr.change(() => (find("game").volume = 0.42));
  await title("keys.0", "Game\n42%", "a long message");
  delete xlr.state.padding;
  find("game").volume = 0.43;
  const connections = xlr.connections;
  const text = JSON.stringify(xlr.state);
  for (const ws of xlr.wss.clients) {
    ws.send(text.slice(0, 1000), { fin: false });
    ws.ping();
    ws.send(text.slice(1000), { fin: true });
  }
  await title("keys.0", "Game\n43%", "a message in two parts with a ping between");
  assert.equal(xlr.connections, connections, "on the same connection");
});

test("the manifest matches the plugin", async () => {
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(manifest.version, pkg.version);
  const gainSteps = manifest.actions.find((a) => a.id === "mic").params[0].options;
  assert.ok(gainSteps.every(([value]) => Number.isInteger(Number(value))), "whole dB steps only");
  const source = readFileSync(join(root, "plugin.js"), "utf8");
  for (const a of manifest.actions) {
    assert.ok(source.includes(`case "${a.id}":`), `${a.id} is in the plugin`);
    for (const p of a.params) assert.ok(source.includes(`settings?.${p.key}`), `${a.id}'s ${p.key} is used`);
  }
  assert.ok(!existsSync(join(root, "mutes.json")), "the test wrote only to its own folder");
});

test("quits when HubDeck closes the connection", async () => {
  socket.close();
  assert.equal(await Promise.race([ended, sleep(2000).then(() => "still running")]), 0);
});

let failed = 0;
await startPlugin();
for (const [name, run] of tests) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
    xlr.commands.splice(0);
    Object.assign(xlr, { delay: 0, stale: 0, refuse: null, answers: true });
  }
}
plugin.kill();
await xlr.stop().catch(() => {});
wss.close();
for (const ws of wss.clients) ws.terminate();
rmSync(work, { recursive: true, force: true });
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
