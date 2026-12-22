// OpenXLR for HubDeck: the mixer's channels and mixes, the microphone's gain and mute, the headphone volume, 48V, low
// impedance, profiles and soundboard clips on the deck's keys, knobs, rollers, faders and dial.

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { OpenXlr } = require("./openxlr.js");
const dial = require("./dial.js");

const { HUBDECK_PORT, HUBDECK_PLUGIN, HUBDECK_TOKEN } = process.env;
const RED = "#ff0000";
const ARMED_FOR = 3_000;
const NOTICE_FOR = 2_500;
/** At least this long between two values of one control: OpenXLR takes 100 commands a second. */
const VALUE_EVERY = 40;

const ws = new WebSocket(`ws://127.0.0.1:${HUBDECK_PORT}`);
const xlr = new OpenXlr();

function send(message) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}
const log = (message) => send({ event: "log", message });

const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
const short = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1).trimEnd()}…` : String(s));
const percent = (v) => `${Math.round(v * 100)}%`;

// ---------- the controls ----------

/** context -> { action, settings } of the controls on screen */
const controls = new Map();
/** context -> what was last sent for it, to send only changes */
const shown = new Map();
/** LED -> the control that lit it */
const lit = new Map();
/** context -> { text, timer } a short message on the control */
const notices = new Map();
/** context -> timer of a control waiting for its second press */
const armed = new Map();
/** controls held down */
const down = new Set();
/** context -> the clip that plays while the control is held */
const heldClips = new Map();

/** The round screen itself, not what holding or double-pressing it does. */
const isDial = (context) => /^(.*\/)?dial$/.test(context);
/** The light of a knob or fader, whatever page it is on; null for a control without one. */
const ledOf = (context) => context.match(/^(?:.*\/)?((?:knobs|faders)\.\d+)$/)?.[1] ?? null;

// ---------- changing values ----------

/**
 * Values on their way to OpenXLR: name -> { value, next, context }. A control shows the value it was turned to from
 * the first tick, not what OpenXLR last reported, until OpenXLR has answered for it. While an answer is out only the
 * latest value waits, so a fast turn never queues up.
 */
const changing = new Map();
const now = (name, reported) => (changing.has(name) ? changing.get(name).value : reported);

async function change(name, context, value, commands) {
  const busy = changing.get(name);
  if (busy) return Object.assign(busy, { value, next: commands, context });
  const entry = { value, next: commands, context };
  changing.set(name, entry);
  let error = null;
  while (entry.next && !error) {
    const batch = entry.next;
    entry.next = null;
    const answers = await Promise.all([...batch.map((c) => xlr.command(c)), sleep(VALUE_EVERY)]);
    error = answers.find((a) => a) ?? null;
  }
  changing.delete(name);
  if (error) refused(entry.context, error);
  renderAll();
}

const sleep = (ms) => new Promise((r) => setTimeout(() => r(null), ms));

/** Shows on the control that OpenXLR did not do it; the reason goes to HubDeck's log. */
function refused(context, reason) {
  log(`OpenXLR did not do it: ${reason}`);
  notice(context, /not answer/.test(reason) ? "OpenXLR didn't\nanswer" : /isn't running/.test(reason) ? "OpenXLR\nnot running" : "OpenXLR\nrefused");
}

function notice(context, message) {
  clearTimeout(notices.get(context)?.timer);
  const timer = setTimeout(() => {
    notices.delete(context);
    render(context);
  }, NOTICE_FOR);
  notices.set(context, { text: message, timer });
  // a knob, roller or fader has no screen of its own: HubDeck shows it on the dial
  if (hasNoScreen(context)) send({ event: "showFeedback", caption: message.replace("\n", " ") });
  render(context);
}

const hasNoScreen = (context) => /^(?:.*\/)?(knobs|rollers|faders)\./.test(context);

// ---------- what OpenXLR has ----------

/** The item a setting names, by its id or its name; upper and lower case don't matter. */
function find(list, wanted) {
  const w = String(wanted ?? "").trim().toLowerCase();
  if (!w) return null;
  return list?.find((x) => x.id.toLowerCase() === w) ?? list?.find((x) => x.name.trim().toLowerCase() === w) ?? null;
}

const sendsOf = (channel) => Object.keys(channel.levels ?? {});

/** A channel is muted when it is muted in every mix. */
function channelMuted(channel) {
  const sends = sendsOf(channel);
  return now(`mute ${channel.id}`, sends.length > 0 && sends.every((mix) => channel.mutedIn?.includes(mix)));
}

const mixMuted = (mix) => now(`mixmute ${mix.id}`, Boolean(mix.muted || (mix.kind === "monitor" && xlr.state.mixer.monitorMuted)));

/**
 * What a control works on, as OpenXLR has it now, or { problem } with the reason there is nothing.
 * level: { value, max, min, text } and how to set it; muted and mute(): only where there is a mute.
 */
function target(action, settings) {
  const s = xlr.state;
  if (!s) return { problem: "OpenXLR\nnot running" };
  const step = Number(settings?.step);
  switch (action) {
    case "channel": {
      if (!s.mixer) return { problem: "Mixer\nnot ready" };
      if (!String(settings?.channel ?? "").trim()) return { problem: "Set a\nchannel" };
      const channel = find(s.mixer.channels, settings.channel);
      if (!channel) return { problem: `No channel\n${short(settings.channel, 14)}` };
      const value = now(`volume ${channel.id}`, channel.volume ?? 1);
      return {
        name: channel.name,
        value,
        text: percent(value),
        muted: channelMuted(channel),
        turned: (ticks) => clamp(value + (ticks * (step || 2)) / 100, 0, 1),
        slid: (at) => at,
        set: (context, v) => change(`volume ${channel.id}`, context, v, [{ cmd: "setChannelVolume", channel: channel.id, value: v }]),
        mute: (context) => muteChannel(context, channel),
      };
    }
    case "mix": {
      if (!s.mixer) return { problem: "Mixer\nnot ready" };
      if (!String(settings?.mix ?? "").trim()) return { problem: "Set a\nmix" };
      const mix = find(s.mixer.mixes, settings.mix);
      if (!mix) return { problem: `No mix\n${short(settings.mix, 14)}` };
      const value = now(`mix ${mix.id}`, mix.volume ?? 1);
      const muted = mixMuted(mix);
      return {
        name: mix.name,
        value,
        text: percent(value),
        muted,
        // OpenXLR's own window can raise a monitor mix over 100%: turning stops at 100%, but never drops to it
        turned: (ticks) => clamp(value + (ticks * (step || 2)) / 100, 0, Math.max(1, value)),
        slid: (at) => at,
        set: (context, v) => change(`mix ${mix.id}`, context, v, [{ cmd: "setMixVolume", mix: mix.id, value: v }]),
        mute: (context) => change(`mixmute ${mix.id}`, context, !muted, [{ cmd: "setMixMuted", mix: mix.id, value: !muted }]),
      };
    }
    case "mic":
      return hardware("gain", "mic gain", (device, caps) => {
        const max = caps.gainMaxDb || 75;
        const gain = now("gain", device.gainDb);
        const muted = now("micmute", Boolean(device.mute));
        return {
          name: "Mic",
          value: gain / max,
          text: `${Math.round(gain)} dB`,
          muted,
          // whole dB: the Wave XLR reports no finer, so a smaller step would never get anywhere
          turned: (ticks) => clamp(Math.round(gain + ticks * (step || 1)), 0, max),
          set: (context, v) => change("gain", context, v, [{ cmd: "set", control: "gain", value: v }]),
          mute: caps.mute ? (context) => change("micmute", context, !muted, [{ cmd: "set", control: "mute", value: !muted }]) : null,
        };
      });
    case "headphones":
      return hardware("hpVolume", "headphones", (device) => {
        // shown as OpenXLR shows it: 0% is -60 dB and 100% is 0 dB
        const value = (60 + now("headphones", device.hpVolumeDb)) / 60;
        return {
          name: "Headphones",
          value,
          text: percent(value),
          turned: (ticks) => Math.round((clamp(value + (ticks * (step || 2)) / 100, 0, 1) * 60 - 60) * 10) / 10,
          set: (context, db) => change("headphones", context, db, [{ cmd: "set", control: "hpVolumeDb", value: db }]),
        };
      });
    case "phantom":
    case "lowimpedance": {
      const control = action === "phantom" ? "phantom" : "lowImpedance";
      return hardware(control, action === "phantom" ? "48V" : "low impedance", (device) => {
        const on = now(control, Boolean(device[control]));
        return { name: action === "phantom" ? "48V" : "Low impedance", on, toggle: (context) => change(control, context, !on, [{ cmd: "set", control, value: !on }]) };
      });
    }
    case "profile": {
      const wanted = String(settings?.profile ?? "").trim();
      if (!wanted) return { problem: "Set a\nprofile" };
      const name = s.profiles?.find((p) => p === wanted) ?? s.profiles?.find((p) => p.toLowerCase() === wanted.toLowerCase());
      if (!name) return { problem: `No profile\n${short(wanted, 14)}` };
      return { name, on: s.activeProfile === name };
    }
    case "clip": {
      const board = s.mixer?.soundboard;
      if (!board) return { problem: "Mixer\nnot ready" };
      if (!String(settings?.clip ?? "").trim()) return { problem: "Set a\nclip" };
      const clip = find(board.clips, settings.clip);
      if (!clip) return { problem: `No clip\n${short(settings.clip, 14)}` };
      if (!board.enabled) return { problem: "Soundboard\nis off" };
      return { name: clip.name, on: Boolean(clip.playing), clip };
    }
    default:
      return { problem: "Unknown\naction" };
  }
}

/** A control of the interface itself: there only while it is plugged in, and only if it has that control. */
function hardware(capability, what, make) {
  const { connected, capabilities, state } = xlr.state;
  if (!connected || !state) return { problem: "No audio\ninterface" };
  if (!capabilities?.[capability]) return { problem: `No ${what}\non this device` };
  return make(state, capabilities);
}

// ---------- muting a channel ----------

// A channel has one mute per mix. Muting it here mutes it in all of them, and unmuting brings back the mixes it was
// heard in before: a microphone is normally muted in the monitor mixes, and opening those would put your own voice in
// your headphones. What was muted before is kept in a file, for a channel unmuted after a restart.
const MUTES = path.join(__dirname, "mutes.json");
let mutedBefore = {};
try {
  mutedBefore = JSON.parse(fs.readFileSync(MUTES, "utf8")) ?? {};
} catch {
  // none kept yet
}

function muteChannel(context, channel) {
  const name = `mute ${channel.id}`;
  const muted = channelMuted(channel);
  const sends = sendsOf(channel);
  if (!muted) {
    // while a change is on its way the report is neither the one before nor the one after: keep what was noted
    if (!changing.has(name)) {
      mutedBefore[channel.id] = sends.filter((mix) => channel.mutedIn?.includes(mix));
      try {
        fs.writeFileSync(`${MUTES}.new`, JSON.stringify(mutedBefore));
        fs.renameSync(`${MUTES}.new`, MUTES);
      } catch (e) {
        log(`could not write mutes.json: ${e.code}`);
      }
    }
    return change(name, context, true, sends.map((mix) => ({ cmd: "setChannelMuted", channel: channel.id, mix, value: true })));
  }
  const monitors = xlr.state.mixer.mixes.filter((mix) => mix.kind === "monitor").map((mix) => mix.id);
  // muted somewhere else, so not noted here: a microphone stays out of the monitor mixes
  let keep = Array.isArray(mutedBefore[channel.id]) ? mutedBefore[channel.id] : channel.microphone ? monitors : [];
  if (sends.every((mix) => keep.includes(mix))) keep = [];
  return change(name, context, false, sends.map((mix) => ({ cmd: "setChannelMuted", channel: channel.id, mix, value: keep.includes(mix) })));
}

// ---------- showing ----------

function look(context, { action, settings }) {
  const note = notices.get(context);
  const t = target(action, settings);
  if (note) return { title: note.text, state: false, muted: t.muted, notice: true };
  if (t.problem) return { title: t.problem, state: false, notice: true };
  if (armed.has(context)) return { title: `Press again\nfor 48V ${t.on ? "off" : "on"}`, state: true, notice: true };
  const name = short(t.name, 14);
  if (action === "phantom" || action === "lowimpedance") return { title: `${name}\n${t.on ? "on" : "off"}`, state: t.on };
  if (t.on !== undefined) return { title: name, state: t.on };
  return { title: `${name}\n${t.muted ? "Muted" : t.text}`, state: Boolean(t.muted), muted: t.muted, level: t };
}

function render(context) {
  const control = controls.get(context);
  if (!control) return;
  const at = look(context, control);
  const before = shown.get(context) ?? {};
  const next = { title: at.title, state: at.state };
  if (isDial(context) && (at.level || at.notice)) {
    next.title = ""; // no label over the picture
    next.image = at.level ? dial.level(at.level) : dial.notice(at.title);
    if (before.image !== next.image) send({ event: "setImage", context, image: next.image });
  } else if (before.image) send({ event: "setImage", context, image: null });
  if (before.title !== next.title) send({ event: "setTitle", context, title: next.title });
  if (before.state !== next.state) send({ event: "setState", context, state: next.state });
  shown.set(context, next);
  light(context, Boolean(at.muted));
}

function renderAll() {
  for (const context of controls.keys()) render(context);
}

/** The light of a muted knob or fader is red; otherwise it is the profile's. */
function light(context, on) {
  const led = ledOf(context);
  if (!led || on === (lit.get(led) === context)) return;
  if (on) lit.set(led, context);
  else lit.delete(led);
  send({ event: "setLed", context: led, color: on ? RED : null });
}

/** What a knob, roller or fader was just set to, shown on the dial for a moment by HubDeck. */
function feedback(context) {
  if (!hasNoScreen(context)) return;
  const at = look(context, controls.get(context));
  if (at.level) send({ event: "showFeedback", value: clamp(at.level.value, 0, 1), caption: `${at.level.name} ${at.level.muted ? "muted" : at.level.text}` });
}

// ---------- presses, turns and slides ----------

function press(context, { action, settings }, held) {
  const t = target(action, settings);
  if (t.problem) return notice(context, t.problem);
  switch (action) {
    case "phantom":
      if (!confirmed(context)) return;
      t.toggle(context);
      return renderAll();
    case "lowimpedance":
      t.toggle(context);
      return renderAll();
    case "profile":
      return ask(context, { cmd: "loadProfile", name: t.name });
    case "clip": {
      if (t.clip.mode !== "hold") return ask(context, { cmd: "playClip", clip: t.clip.id });
      // without a release to wait for, the next press ends it
      if (!held) return ask(context, { cmd: "playClip", clip: t.clip.id, mode: "toggle" });
      heldClips.set(context, t.clip.id);
      return ask(context, { cmd: "playClip", clip: t.clip.id });
    }
    default:
      if (!t.mute) return;
      t.mute(context);
      renderAll();
      feedback(context);
  }
}

async function ask(context, command) {
  const error = await xlr.command(command);
  if (error) refused(context, error);
}

function release(context) {
  const clip = heldClips.get(context);
  if (clip === undefined) return;
  heldClips.delete(context);
  ask(context, { cmd: "releaseClip", clip });
}

/** False on a first press, which arms the control; true on a second one within three seconds. */
function confirmed(context) {
  const timer = armed.get(context);
  clearTimeout(timer);
  if (timer) return armed.delete(context);
  armed.set(
    context,
    setTimeout(() => {
      armed.delete(context);
      render(context);
    }, ARMED_FOR),
  );
  render(context);
  return false;
}

function setLevel(context, { action, settings }, value) {
  const t = target(action, settings);
  if (t.problem) return notice(context, t.problem);
  const v = value(t);
  if (v === undefined) return;
  t.set(context, Math.round(v * 1000) / 1000);
  renderAll();
  feedback(context);
}

// ---------- HubDeck ----------

ws.onopen = () => {
  send({ event: "register", plugin: HUBDECK_PLUGIN, token: HUBDECK_TOKEN });
  xlr.start();
};

ws.onmessage = ({ data }) => {
  let m;
  try {
    m = JSON.parse(data);
  } catch {
    return; // not a message
  }
  const { context } = m;
  const control = { action: m.action, settings: m.settings ?? {} };
  switch (m.event) {
    case "willAppear":
      controls.set(context, control);
      shown.delete(context);
      render(context);
      break;
    case "willDisappear":
      release(context);
      light(context, false); // HubDeck keeps a plugin's light until it is told
      clearTimeout(notices.get(context)?.timer);
      clearTimeout(armed.get(context));
      for (const of of [controls, shown, notices, armed, down]) of.delete(context);
      break;
    case "keyDown":
      down.add(context);
      controls.set(context, control);
      press(context, control, true);
      break;
    case "keyUp":
      // a release with no press before it is the press itself: HubDeck sends it this way when the control also has
      // something to do when held or pressed twice
      if (down.delete(context)) release(context);
      else {
        controls.set(context, control);
        press(context, control, false);
      }
      break;
    case "dialRotate":
      controls.set(context, control);
      setLevel(context, control, (t) => t.turned?.(m.ticks));
      break;
    case "slide":
      controls.set(context, control);
      setLevel(context, control, (t) => t.slid?.(clamp(m.value / 100, 0, 1)));
      break;
    case "error":
      console.error(m.message);
      break;
  }
};

// HubDeck closed the connection: quit, it starts the plugin again next time
ws.onclose = () => process.exit(0);

let lastReason = null;
xlr.on("up", () => {
  lastReason = null;
  log(`connected to OpenXLR ${xlr.state.daemonVersion}`);
});
xlr.on("state", renderAll);
xlr.on("down", (reason) => {
  if (reason !== lastReason) log(`no connection to OpenXLR: ${reason}`);
  lastReason = reason;
  heldClips.clear();
  renderAll();
});
