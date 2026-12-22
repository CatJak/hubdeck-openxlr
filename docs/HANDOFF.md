# Handoff

Written 2026-12-22, at version 0.2.0.

## State

All eight actions are built: channel, mix, microphone, headphone volume, 48V, low impedance,
profile, soundboard clip. Since 0.2.0 they cover all nine interfaces OpenXLR supports, both inputs
and headphone jacks of a Wave XLR Pro, additional interfaces by name, and the gain and mute of any
other microphone that is a channel in OpenXLR. With those settings left blank nothing changed from
0.1.0. Files: `plugin.js` (the controls), `openxlr.js` (the connection),
`dial.js` (the round screen), `test/`.

## Verified, and how

| What | How |
|---|---|
| Every action, reconnecting, refusals, lights, the dial | `npm test`: 30 checks against a fake HubDeck and a fake OpenXLR |
| That the tests notice mistakes | 23 deliberate faults, one at a time: each was caught |
| Volumes, mutes, gain, headphones, 48V, low impedance, profiles, clips, a restart of the daemon | OpenXLR 0.9.10 built from source with a file in place of the Wave XLR's USB side, and the fake HubDeck: 17 checks, on a simulated first-generation Wave XLR |
| Gain over its whole range, mute, headphones, 48V and low impedance on each of the nine models | the same way, each model simulated: 9 checks |
| A Pro with a Wave:3 beside it, the Pro's second input and jack, its 48V wait, two units of one model, unplugging, another brand's microphone | the same way: 8 checks. The other brand's microphone was a virtual PipeWire source; the simulated Pro held its input for 6 s, not 13. The scripts for these rows were temporary and are not in the repository |
| A knob turned while OpenXLR's newest state is an old one (see below) | the same way, one tick exactly then: 0.1.0 got 2 of 2 wrong (60 dB became 1 dB), 0.2.0 got 3 of 3 right |
| HubDeck's messages, light names and page contexts | read in HubDeck 0.2.9's source only |
| Anything on a real deck, in the real HubDeck, or with a real interface of any model | not yet |

## Worth knowing

- OpenXLR's own deck plugin can't run in HubDeck on Linux: HubDeck reports the platform as "mac" and
  that plugin is for Linux only (`sdplugins.rs`, `platform()`). It would have no faders or lights.
- `openxlr-control`, the helper OpenXLR has for such clients, took about 60 MB just to pass messages
  on, so the plugin opens the socket itself.
- A first-generation Wave XLR reports its gain in whole dB (`WaveXlrMk1Device.cs`, `Decode`).
  Smaller steps would never get anywhere.
- OpenXLR counts 15 s after every 48V switch on every model, but only the Pro's firmware holds its
  input (about 13 s, `DeviceManager.cs`), so the plugin shows the wait only with two XLR inputs.
- A second unit is written with `setWaveControl`, the main one with `set`. A unit that isn't driven
  as an additional interface refuses both, and the key says it isn't used.
- While several things change at once, OpenXLR 0.9.10 can send a state from before a change after that
  change's answer; it stood for up to 154 ms before the next one. A tick in that gap counted from the
  old value, so a control now keeps the value it was set to for half a second after the answer
  (`KEPT_FOR` in `plugin.js`).
- HubDeck names lights without the page (`knobs.0`) and keeps a plugin's light until told
  otherwise.

## Next

1. The steps in the README's "Testing on your deck", above all step 4 (the headphones when the
   microphone is muted) and step 11 (the processor). Step 12 needs hardware beyond one interface.
2. Left out until OpenXLR confirms them on this unit: ClipGuard and the mic/PC crossfade.
