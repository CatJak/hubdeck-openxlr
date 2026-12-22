# OpenXLR for HubDeck

A [HubDeck](https://github.com/Przemotar/hubdeck) plugin that puts
[OpenXLR](https://github.com/emaspa/openxlr) on the deck: its mixer on the faders and knobs, the
Wave XLR's microphone and headphones, 48V, profiles and the soundboard.

| Action | Where | What the control does |
|---|---|---|
| **Channel** | fader, knob, roller, dial, key | Sets one channel's volume (Game, Music, Voice Chat, XLR 1, ...). A press mutes it in every mix; the next press opens it again. |
| **Mix** | fader, knob, roller, dial, key | The same for a mix's master (Monitor A, Stream, Chat, ...). |
| **Microphone** | knob, roller, dial, key | Turns the interface's microphone gain, in whole dB. A press mutes the microphone on the interface itself. |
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
name. These list the names OpenXLR has:

```bash
curl -s --unix-socket "$XDG_RUNTIME_DIR/openxlr/control.sock" http://localhost/api/v1/channels | python3 -c 'import json,sys; [print(x["name"]) for x in json.load(sys.stdin)]'
```

```bash
curl -s --unix-socket "$XDG_RUNTIME_DIR/openxlr/control.sock" http://localhost/api/v1/mixes | python3 -c 'import json,sys; [print(x["name"]) for x in json.load(sys.stdin)]'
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

The plugin has not run on a real deck or with a real Wave XLR yet (see [Tests](#tests)). This is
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
that behaves like version 0.9.10 with a first-generation Wave XLR. It uses a folder of its own and
never reaches an OpenXLR of yours.

Version 0.1.0 was also run against OpenXLR 0.9.10 itself, built from source, with a file standing
in for the Wave XLR's USB side. It has not run in the real HubDeck, on a deck, or with a real Wave
XLR.

## License

Copyright (C) 2026 CatJak

This program is free software: you can redistribute it and/or modify it under the terms of the
GNU General Public License as published by the Free Software Foundation, version 3.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
[GNU General Public License](LICENSE) for more details.
