// A stand-in for OpenXLR's daemon: a WebSocket server on a Unix socket, with a state message shaped like the one
// OpenXLR 0.9.10 sends for a first-generation Wave XLR, cut down to what the plugin reads and a little more.

import { createServer } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { WebSocketServer } from "ws";

const MIXES = ["monitor", "monitor2", "stream", "chat", "auxout"];
const channel = (id, name, volume, mutedIn = [], microphone = false) => ({ id, name, volume, levels: Object.fromEntries(MIXES.map((m) => [m, 1])), mutedIn, microphone, present: true });
const mix = (id, name, kind) => ({ id, name, kind, volume: 1, muted: false });
const clip = (id, name, mode) => ({ id, name, mode, loop: false, loaded: true, playing: false, status: "ready" });

export function wave() {
  return {
    type: "state",
    daemonVersion: "0.9.10",
    connected: true,
    device: { vendor: "Elgato", model: "Wave XLR", usbId: "0fd9:007d" },
    capabilities: { gain: true, mute: true, hpVolume: true, lowImpedance: true, phantom: true, gainMaxDb: 75 },
    state: { gainDb: 40, mute: false, hpVolumeDb: -30, phantom: false, lowImpedance: false },
    mixer: {
      channels: [
        channel("xlr1", "XLR 1", 1, ["monitor", "monitor2"], true),
        channel("game", "Game", 0.5),
        channel("music", "Music", 0.8, ["stream"]),
        channel("voicechat", "Voice Chat", 1),
      ],
      mixes: [mix("monitor", "Monitor A", "monitor"), mix("monitor2", "Monitor B", "monitor"), mix("stream", "Stream", "virtualMic"), mix("chat", "Chat", "virtualMic"), mix("auxout", "Aux", "auxPort")],
      monitorMuted: false,
      soundboard: { channel: "sfx", enabled: true, available: true, clips: [clip("applause", "Applause", "overlap"), clip("horn", "Air Horn", "hold")], playing: [] },
    },
    profiles: ["Streaming", "Late night"],
    activeProfile: "Streaming",
  };
}

const model = (name, usbId, gainMaxDb, more) => ({ name, usbId, capabilities: { gain: true, mute: true, hpVolume: true, lowImpedance: true, phantom: true, gainMaxDb, xlrInputs: 1, hpOutputs: 1, xlrJacks: true, ...more } });
const usbMic = { lowImpedance: false, phantom: false, xlrJacks: false };

/** What OpenXLR 0.9.10 says each interface it supports can do. */
export const MODELS = [
  model("Wave XLR", "0fd9:007d", 75),
  model("Wave XLR MK.2", "0fd9:00b6", 80),
  model("Wave XLR Pro", "0fd9:00b4", 80, { xlrInputs: 2, hpOutputs: 2 }),
  model("XLR Dock", "0fd9:00a6", 75),
  model("Wave XLR Dock MK.2", "0fd9:00c7", 80),
  model("Wave:3", "0fd9:0070", 40, usbMic),
  model("Wave:3 MK.2", "0fd9:00ca", 40, usbMic),
  model("Wave:1", "0fd9:006e", 40, usbMic),
  model("Wave Neo", "0fd9:0098", 30, usbMic),
];

/** An interface as an entry of waveInterfaces. Every model reports the second input's and jack's fields. */
export function unit(name, port, more) {
  const { usbId, capabilities } = MODELS.find((m) => m.name === name);
  const state = { gainDb: 10, mute: false, phantom: false, gain2Db: 20, mute2: false, phantom2: false, hpVolumeDb: -30, hp2VolumeDb: -30, lowImpedance: false, phantomSettling: false, phantomSettling2: false, phantomSettleSeconds: 0, phantomSettleSeconds2: 0 };
  return { id: `${usbId}@${port}`, name: `Elgato ${name} (${port})`, active: false, enabled: false, connected: false, capabilities, state, ...more };
}

/** Attach these interfaces, the first as the main one, which the top of the state describes as well. */
export function attach(s, main, ...others) {
  Object.assign(main, { active: true, connected: true });
  Object.assign(s, { connected: true, capabilities: main.capabilities, state: main.state, waveInterfaces: [main, ...others] });
}

const FIELD = { gain: "gainDb", gain2: "gain2Db" };
/** Writes a control the way OpenXLR does, or says why not. */
function write({ capabilities, state }, control, value) {
  if (/2/.test(control) && !((control.startsWith("hp") ? capabilities.hpOutputs : capabilities.xlrInputs) > 1)) return `${control} is not supported`;
  if (control === "phantom" && !capabilities.phantom) return "phantom is not supported";
  state[FIELD[control] ?? control] = FIELD[control] ? Math.round(value) : value; // gain in whole dB, as the interfaces report it
  return null;
}

export class FakeOpenXlr {
  state = wave();
  /** every command, without its requestId */
  commands = [];
  /** how long it takes to answer */
  delay = 0;
  /** after an answer, send the state from before the command once more, and the new one this many ms later */
  stale = 0;
  /** false: takes commands and never answers */
  answers = true;
  /** a reason to refuse everything */
  refuse = null;
  connections = 0;
  #busy = Promise.resolve();

  constructor(file) {
    this.file = file;
  }

  async start() {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    rmSync(this.file, { force: true });
    this.http = createServer();
    this.wss = new WebSocketServer({ server: this.http, path: "/api/v1/events" });
    this.wss.on("connection", (ws) => {
      this.connections++;
      ws.send(JSON.stringify(this.state));
      // one command after the other, as OpenXLR does them
      ws.on("message", (raw) => (this.#busy = this.#busy.then(() => this.#take(ws, JSON.parse(raw)))));
    });
    this.meters = setInterval(() => this.send({ type: "meters", levels: { "ch:game": [0.4, 0.4] } }), 66);
    await new Promise((r) => this.http.listen(this.file, r));
  }

  async stop() {
    clearInterval(this.meters);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
    await new Promise((r) => this.http.close(r));
    rmSync(this.file, { force: true });
  }

  send(message) {
    for (const ws of this.wss.clients) ws.send(JSON.stringify(message));
  }

  /** Something changed in OpenXLR itself. */
  change(edit) {
    edit(this.state);
    this.send(this.state);
  }

  async #take(ws, { requestId, ...c }) {
    this.commands.push(c);
    if (!this.answers) return;
    if (this.delay) await new Promise((r) => setTimeout(r, this.delay));
    const before = JSON.stringify(this.state);
    const error = this.refuse ?? this.#apply(c);
    if (!error) this.send(this.state);
    ws.send(JSON.stringify({ type: "commandResult", requestId, error }));
    if (this.stale) {
      ws.send(before);
      setTimeout(() => this.send(this.state), this.stale);
    }
  }

  #apply(c) {
    const { mixer } = this.state;
    const ch = mixer.channels.find((x) => x.id === c.channel);
    const mx = mixer.mixes.find((x) => x.id === c.mix);
    const cl = mixer.soundboard.clips.find((x) => x.id === c.clip);
    switch (c.cmd) {
      case "setChannelVolume":
        ch.volume = c.value;
        return null;
      case "setChannelMuted":
        ch.mutedIn = MIXES.filter((m) => (m === c.mix ? c.value : ch.mutedIn.includes(m)));
        return null;
      case "setMixVolume":
        mx.volume = c.value;
        return null;
      case "setMixMuted":
        mx.muted = c.value;
        if (mx.kind === "monitor" && !c.value) mixer.monitorMuted = false;
        return null;
      case "set":
        return write(this.state, c.control, c.value);
      case "setWaveControl": {
        const entry = this.state.waveInterfaces.find((u) => u.id === c.device);
        return entry?.active || entry?.enabled ? write(entry, c.control, c.value) : "setWaveControl: enable this attached interface first";
      }
      case "setCaptureGain":
        ch.captureGain.gainDb = Math.min(ch.captureGain.maxDb, Math.max(ch.captureGain.minDb, c.value));
        return null;
      case "setCaptureMuted":
        ch.captureGain.muted = c.value;
        return null;
      case "loadProfile":
        this.state.activeProfile = c.name;
        return null;
      case "playClip":
        cl.playing = true;
        return null;
      case "releaseClip":
        cl.playing = false;
        return null;
      default:
        return `unknown command ${c.cmd}`;
    }
  }
}
