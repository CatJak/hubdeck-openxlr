# Handoff

Written 2026-12-22, at version 0.1.0.

## State

All eight actions are built: channel, mix, microphone, headphone volume, 48V, low impedance,
profile, soundboard clip. Files: `plugin.js` (the controls), `openxlr.js` (the connection),
`dial.js` (the round screen), `test/`.

## Verified, and how

| What | How |
|---|---|
| Every action, reconnecting, refusals, lights, the dial | `npm test`: 24 checks against a fake HubDeck and a fake OpenXLR |
| That the tests notice mistakes | ten deliberate faults, one at a time: each was caught |
| Volumes, mutes, gain, headphones, 48V, low impedance, profiles, clips, a restart of the daemon | OpenXLR 0.9.10 built from source with a file in place of the Wave XLR's USB side, and the fake HubDeck: 17 checks. The scripts were temporary and are not in the repository |
| HubDeck's messages, light names and page contexts | read in HubDeck 0.2.9's source only |
| Anything on a real deck, in the real HubDeck, or with a real Wave XLR | not yet |

## Worth knowing

- OpenXLR's own deck plugin can't run in HubDeck on Linux: HubDeck reports the platform as "mac" and
  that plugin is for Linux only (`sdplugins.rs`, `platform()`). It would have no faders or lights.
- `openxlr-control`, the helper OpenXLR has for such clients, took about 60 MB just to pass messages
  on, so the plugin opens the socket itself.
- A first-generation Wave XLR reports its gain in whole dB (`WaveXlrMk1Device.cs`, `Decode`).
  Smaller steps would never get anywhere.
- HubDeck names lights without the page (`knobs.0`) and keeps a plugin's light until told
  otherwise.

## Next

1. The steps in the README's "Testing on your deck", above all step 4 (the headphones when the
   microphone is muted) and step 11 (the processor).
2. Left out until OpenXLR confirms them on this unit: ClipGuard and the mic/PC crossfade.
