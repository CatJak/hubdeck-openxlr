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

export class FakeOpenXlr {
  state = wave();
  /** every command, without its requestId */
  commands = [];
  /** how long it takes to answer */
  delay = 0;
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
    const error = this.refuse ?? this.#apply(c);
    if (!error) this.send(this.state);
    ws.send(JSON.stringify({ type: "commandResult", requestId, error }));
  }

  #apply(c) {
    const { mixer, state } = this.state;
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
        if (c.control === "gain") state.gainDb = Math.round(c.value); // as the Wave XLR reports it
        else state[c.control] = c.value;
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
