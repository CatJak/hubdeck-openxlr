// The connection to OpenXLR's daemon: a WebSocket over its private Unix socket, as described in OpenXLR's
// docs/api.md and docs/http-api.md. Node's own WebSocket cannot open a Unix socket, so the few parts of the protocol
// needed here (text messages, ping, close) are written out below.

"use strict";

const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { randomBytes, createHash } = require("node:crypto");
const { EventEmitter } = require("node:events");

/** The largest message OpenXLR sends. */
const MAX_MESSAGE = 8 * 1024 * 1024;
const OPENING_MS = 10_000;
const ANSWER_MS = 5_000;
const RETRY_MS = [500, 10_000];
const METERS = Buffer.from('{"type":"meters"');

/** Where the daemon listens: only its own user can open it. */
function socketPath(env = process.env) {
  const base = env.XDG_RUNTIME_DIR || env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "openxlr", "control.sock");
}

/** One WebSocket connection. Calls `onText(buffer)` for each message and `onClose(reason)` once. */
class Connection {
  constructor(file, onOpen, onText, onClose) {
    this.onText = onText;
    this.onClose = onClose;
    this.buffer = Buffer.alloc(0);
    this.parts = [];
    this.size = 0;
    const key = randomBytes(16).toString("base64");
    this.request = http.request({
      socketPath: file,
      path: "/api/v1/events",
      agent: false,
      headers: { Host: "localhost", Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key },
    });
    this.deadline = setTimeout(() => this.close("OpenXLR did not answer"), OPENING_MS);
    this.request.on("error", (e) => this.close(e.code ?? e.message));
    this.request.on("response", (res) => {
      res.resume();
      this.close(`OpenXLR answered ${res.statusCode}`);
    });
    this.request.on("upgrade", (res, socket, head) => {
      if (this.closed) return socket.destroy();
      this.socket = socket;
      socket.on("error", (e) => this.close(e.code ?? e.message));
      socket.on("close", () => this.close("the connection ended"));
      const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      if (res.headers["sec-websocket-accept"] !== accept) return this.close("not a WebSocket");
      clearTimeout(this.deadline);
      onOpen();
      socket.on("data", (chunk) => this.receive(chunk));
      if (head.length) this.receive(head);
    });
    this.request.end();
  }

  receive(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    while (!this.closed && this.buffer.length >= 2) {
      const [first, second] = this.buffer;
      let length = second & 0x7f;
      let at = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        at = 10;
      }
      // a server's frames are never masked, and no extension was asked for
      if (second & 0x80 || first & 0x70) return this.close("a malformed message");
      if (this.size + length > MAX_MESSAGE) return this.close("a message over 8 MiB");
      if (this.buffer.length < at + length) return;
      const payload = this.buffer.subarray(at, at + length);
      this.buffer = this.buffer.subarray(at + length);
      this.frame(first & 0x0f, (first & 0x80) !== 0, payload);
    }
  }

  frame(opcode, last, payload) {
    if (opcode === 9) return this.write(10, payload);
    if (opcode === 10) return;
    if (opcode === 8) return this.close(payload.length > 2 ? payload.subarray(2).toString() : "OpenXLR closed the connection");
    if (opcode !== 1 && opcode !== 0) return this.close("a message that is not text");
    this.parts.push(payload);
    this.size += payload.length;
    if (!last) return;
    const message = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts);
    this.parts = [];
    this.size = 0;
    this.onText(message);
  }

  write(opcode, payload) {
    if (this.closed || !this.socket) return;
    const mask = randomBytes(4);
    const head = payload.length < 126 ? Buffer.from([0x80 | opcode, 0x80 | payload.length]) : Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
    this.socket.write(Buffer.concat([head, mask, body]));
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline);
    this.request.destroy();
    this.socket?.destroy();
    this.onClose(reason);
  }
}

/**
 * OpenXLR, connected again whenever it comes back. `state` is its last state message, null while it is not there.
 * Emits "state" for each new one, "up" when it appears, and "down" with the reason when it goes or cannot be reached.
 */
class OpenXlr extends EventEmitter {
  state = null;
  #connection = null;
  #waiting = new Map();
  #retry = RETRY_MS[0];
  #next = 0;

  start() {
    const connection = new Connection(
      socketPath(),
      () => {},
      (message) => this.#receive(message),
      (reason) => {
        this.#connection = null;
        this.state = null;
        for (const answer of [...this.#waiting.values()]) answer("OpenXLR isn't running");
        this.emit("down", reason);
        setTimeout(() => this.start(), this.#retry);
        this.#retry = Math.min(this.#retry * 2, RETRY_MS[1]);
      },
    );
    this.#connection = connection;
  }

  #receive(message) {
    // live levels, fifteen times a second: not used here, so not worth reading
    if (message.subarray(0, METERS.length).equals(METERS)) return;
    let m;
    try {
      m = JSON.parse(message.toString());
    } catch {
      return;
    }
    if (m?.type === "state") {
      const first = !this.state;
      this.state = m;
      this.#retry = RETRY_MS[0];
      if (first) this.emit("up");
      this.emit("state");
    } else if (m?.type === "commandResult") {
      this.#waiting.get(m.requestId)?.(m.error ?? null);
    }
  }

  /** Sends one command. Resolves with null when it is done, or with the reason it was not. */
  command(command) {
    if (!this.state || !this.#connection) return Promise.resolve("OpenXLR isn't running");
    const requestId = `hubdeck-${++this.#next}`;
    return new Promise((resolve) => {
      const answer = (error) => {
        clearTimeout(timer);
        this.#waiting.delete(requestId);
        resolve(error);
      };
      const timer = setTimeout(() => answer("OpenXLR did not answer"), ANSWER_MS);
      this.#waiting.set(requestId, answer);
      this.#connection.write(1, Buffer.from(JSON.stringify({ ...command, requestId })));
    });
  }
}

module.exports = { OpenXlr, socketPath };
