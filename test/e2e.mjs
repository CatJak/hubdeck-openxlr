// End-to-end test: the plugin against a fake HubDeck (a WebSocket server) and a fake OpenXLR (test/fake-openxlr.mjs).
// It runs a copy of the plugin in a folder of its own, so nothing here touches yours. Run with `npm test`.

import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { WebSocketServer } from "ws";
import { FakeOpenXlr } from "./fake-openxlr.mjs";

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
  assert.deepEqual(values, [0.55, 1]);
  assert.equal(find("game").volume, 1);
  xlr.change((s) => (find("game").volume = 0.5));
  await title("keys.0", "Game\n50%", "a change made in OpenXLR shows");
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
  for (const a of manifest.actions) assert.ok(source.includes(`case "${a.id}":`), `${a.id} is in the plugin`);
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
    Object.assign(xlr, { delay: 0, refuse: null, answers: true });
  }
}
plugin.kill();
await xlr.stop().catch(() => {});
wss.close();
for (const ws of wss.clients) ws.terminate();
rmSync(work, { recursive: true, force: true });
console.log(failed ? `${failed} of ${tests.length} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
