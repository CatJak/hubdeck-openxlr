# OpenXLR for HubDeck

A [HubDeck](https://github.com/Przemotar/hubdeck) plugin that puts
[OpenXLR](https://github.com/emaspa/openxlr) on the deck: its mixer on the faders and knobs, your
microphone and headphones, 48V, profiles and the soundboard.

| Action | Where | What the control does |
|---|---|---|
| **Channel** | fader, knob, roller, dial, key | Sets one channel's volume (Game, Music, Voice Chat, XLR 1, ...). A press mutes it in every mix; the next press opens it again. |
| **Mix** | fader, knob, roller, dial, key | The same for a mix's master (Monitor A, Stream, Chat, ...). |
| **Microphone** | knob, roller, dial, key | Turns the microphone's gain, in whole dB. A press mutes the microphone itself, for every program. |
| **Headphone volume** | knob, roller, dial | Turns the interface's headphone volume. |
| **48V phantom power** | key | Press once to arm it, again within 3 seconds to switch it on or off. |
| **Low impedance** | key | Switches the headphones' low impedance mode. |
| **Profile** | key | Loads a profile. |
| **Soundboard clip** | key | Plays a clip, the way the clip is set in OpenXLR (again on top, from the start, on and off, or while held). |

Keys show what is set now (`Game 45%`, `Mic Muted`), whoever changed it: the deck, OpenXLR's
window or the interface itself. A key is red while its channel, mix or microphone is muted, while
48V or low impedance is on, for the profile loaded last, and while its clip plays. A muted knob or
fader has a red light. On the dial, the round screen shows the name, the level and whether it is
muted; turning any other control shows its level there for a moment.

**Opening a muted channel** brings back only the mixes it was heard in before. Your microphone is
normally muted in the monitor mixes, so that you don't hear yourself, and it stays so.

## Which hardware

The plugin works with every interface OpenXLR supports: Wave XLR (first generation, MK.2 and Pro),
XLR Dock (both), Wave:1, Wave:3 (both) and Wave Neo. A control for something yours doesn't have
says so, like `No 48V on this device`. The gain goes as far as each model allows.

With one interface there is nothing to set. The rest is for more than that:

| Setting | On | What to put in |
|---|---|---|
| **Input** | Microphone, 48V | 1 or 2, on a Wave XLR Pro |
| **Headphones** | Headphone volume | 1 or 2, on a Wave XLR Pro |
| **Interface** | Microphone, Headphone volume, 48V, Low impedance | Blank for the main interface, the one in OpenXLR's header. For one that OpenXLR drives as an additional interface, its model, like `Wave:3`. With two of the same model, its whole name, like `Elgato Wave:3 (1-4)`, or just the part in brackets, its USB port. |
| **Microphone channel** | Microphone | For a microphone of any other brand: the name of its channel in OpenXLR. Its gain is then the level the system has for it, the same as in your desktop's sound settings. |

After 48V is switched, a Wave XLR Pro keeps that input muted for about 13 seconds and takes no
unmute until it is done. The keys count the seconds down, and the microphone opens by itself.

## What you need

- **OpenXLR 0.9.10 or later**, running. Releases 0.2.3 to 0.9.9 silence the headphones together
  with the microphone on a first-generation Wave XLR
  ([openxlr#975](https://github.com/emaspa/openxlr/issues/975)).
- **HubDeck** and **Node 22 or later**. No npm packages are needed to run the plugin.
- Linux, as OpenXLR is for Linux only.

On Fedora, OpenXLR is installed like this:

```bash
sudo dnf copr enable emaspa/openxlr
```

```bash
sudo dnf install openxlr
```

```bash
systemctl --user enable --now openxlr-daemon
```

## Install

Clone this repository into HubDeck's plugins folder:

```bash
git clone https://github.com/CatJak/hubdeck-openxlr ~/.local/share/dev.hubdeck.app/plugins/io.github.catjak.openxlr
```

Then restart HubDeck. The actions appear under "What should it do?", in a group called **OpenXLR**.

To update, pull and restart HubDeck:

```bash
git -C ~/.local/share/dev.hubdeck.app/plugins/io.github.catjak.openxlr pull
```

## Names

Channels, mixes, profiles and clips are typed into the control's settings by the name OpenXLR
shows; upper and lower case don't matter. A name that isn't there shows as `No channel` with the
name. These list the names OpenXLR has, for channels, mixes and interfaces:

```bash
curl -s --unix-socket "$XDG_RUNTIME_DIR/openxlr/control.sock" http://localhost/api/v1/channels | python3 -c 'import json,sys; [print(x["name"]) for x in json.load(sys.stdin)]'
```

```bash
curl -s --unix-socket "$XDG_RUNTIME_DIR/openxlr/control.sock" http://localhost/api/v1/mixes | python3 -c 'import json,sys; [print(x["name"]) for x in json.load(sys.stdin)]'
```

```bash
curl -s --unix-socket "$XDG_RUNTIME_DIR/openxlr/control.sock" http://localhost/api/v1/state | python3 -c 'import json,sys; [print(x["name"], "- main" if x["active"] else "- additional" if x["enabled"] else "- not used") for x in json.load(sys.stdin)["waveInterfaces"]]'
```

## Limits

- A fader sets the level it stands at. It has no motor, so it doesn't follow a change made
  somewhere else; the first move takes the level over from where the fader is.
- Turning stops at 100%. A monitor mix raised above that in OpenXLR's window can be turned down.
- Loading a profile sets everything the profile holds, which can include the gain and 48V.
- The red of a profile's key means it was loaded or saved last, not that nothing changed since.
- ClipGuard and the mic/PC crossfade aren't here: OpenXLR hasn't confirmed them on the
  first-generation Wave XLR.
- When OpenXLR starts again, the deck can take up to 10 seconds to find it.

## Testing on your deck

The plugin has not run on a real deck or with a real interface yet (see [Tests](#tests)). This is
what to try, what you should see, and what to run when you don't.

1. **It connects.** Put **Channel** on a key with `Game`. It shows `Game` and its volume. If it
   says `OpenXLR not running`, run:

   ```bash
   systemctl --user status openxlr-daemon --no-pager
   ```

2. **A fader and a knob.** Put `Game` on a fader and `Music` on a knob, and play something in each.
   The sound follows smoothly, the dial shows the level, and OpenXLR's window agrees.
3. **Mute.** Press the knob: the music stops, its light turns red. Press again: it is back and the
   light is the profile's own.
4. **The microphone and your headphones.** Listen to music on the Wave XLR's headphones and press a
   **Microphone** key. The microphone is muted, the interface shows it, and **the music goes on**.
   OpenXLR's fix for this was not tried on a first-generation unit by its developer. If the music
   stops too, collect:

   ```bash
   amixer -c "$(grep -m1 -oP '^\s*\K\d+(?=.*XLR)' /proc/asound/cards)" contents | grep -A2 -i switch
   ```

5. **Your own voice.** Press a **Channel** key with `XLR 1` twice. You must not hear yourself in
   the headphones afterwards, unless you did before.
6. **Gain and headphones.** Turn each a few ticks: OpenXLR's window and what you hear follow, one
   step per tick.
7. **48V.** Only with a microphone that is meant for it or doesn't mind it. One press: `Press
   again`, and nothing happens. Wait: it goes back. Two presses: the 48V light on the interface
   changes.
8. **The mute pad on the interface.** Touch it: the key follows within about a second.
9. **Profile and clip.** Save two profiles in OpenXLR and load each from a key. Turn the soundboard
   on in OpenXLR and play a clip.
10. **The dial.** Put **Channel** on the dial: name, level, `MUTED` when pressed, readable and
    upright.
11. **The processor, the first evening.** One user reported OpenXLR taking several cores and the
    sound stopping ([openxlr#982](https://github.com/emaspa/openxlr/issues/982)); the cause isn't
    known. Look now and then:

    ```bash
    top -b -n 2 -d 3 -p "$(pgrep -d, -x OpenXLR.Daemon)" | tail -n 1
    ```

    The number in the `%CPU` column is per core. If it stays above 100, this puts the sound back to
    how it was without OpenXLR:

    ```bash
    systemctl --user stop openxlr-daemon
    ```

12. **Only if you have them.** A microphone of another brand: add it to OpenXLR as a channel, put
    that name in **Microphone channel**, and turn and press it; your desktop's sound settings show
    the same level and mute. A second interface: name it under **Interface**; only that one changes.
    A Wave XLR Pro: try **Input** 2 and **Headphones** 2, and watch the countdown after 48V.

If anything else goes wrong, this is what the plugin told HubDeck:

```bash
grep -h "io.github.catjak.openxlr" ~/.local/share/dev.hubdeck.app/logs/hubdeck*.log | tail -n 50
```

## How it works

OpenXLR's daemon listens on a private Unix socket, `$XDG_RUNTIME_DIR/openxlr/control.sock`, that
only your own user can open. The plugin connects to it with a WebSocket, gets OpenXLR's state at
every change, and sends the commands in OpenXLR's
[API](https://github.com/emaspa/openxlr/blob/main/docs/api.md). It uses no network. The state also
names your apps and browser tabs; the plugin neither keeps nor logs it.

A turn shows at once and only the newest value goes to OpenXLR, so a fast turn never lags behind.
Which mixes a channel was muted in is kept in `mutes.json` in the plugin's folder, for a channel
opened after a restart.

## Tests

```bash
npm install
```

```bash
npm test
```

`test/e2e.mjs` runs the plugin against a fake HubDeck and a fake OpenXLR (`test/fake-openxlr.mjs`)
that behaves like version 0.9.10, with each of the nine interfaces. It uses a folder of its own and
never reaches an OpenXLR of yours.

Version 0.2.0 was also run against OpenXLR 0.9.10 itself, built from source, with files standing in
for the USB side of all nine interfaces, for two at once, and with a virtual microphone in place of
another brand's. **No real interface was used, of any model.** These runs show that the plugin and
OpenXLR understand each other, not what the hardware does with it. It has also not run in the real
HubDeck or on a deck.

## License

Copyright (C) 2026 CatJak

This program is free software: you can redistribute it and/or modify it under the terms of the
GNU General Public License as published by the Free Software Foundation, version 3.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
[GNU General Public License](LICENSE) for more details.
