# Chord Remote

A hands-free practice-video controller, like a Vidami, where the switches are things you play: an augmented triad pauses, a sus chord like F/G plays, a slide down jumps back 5 seconds, a slide up jumps forward. Your instrument goes into the audio interface as usual; the app listens to that input and drives a YouTube video or a video file.

## Install

Download the file for your system from the repository's **Releases** page (or with the GitHub CLI, for example `gh release download -R gflatmaj7onaflat/chord-remote -p '*.pacman'`).

- **Arch / Omarchy:** `sudo pacman -U chord-remote-*-linux-x64.pacman`. Chord Remote then shows up in the app launcher; install a newer file the same way to update, and `sudo pacman -R chord-remote` removes it.
- **Other Linux:** the `.AppImage` runs without installing (`chmod +x` it first). It needs FUSE 2, which is the `fuse2` package on Arch.
- **Windows:** `chord-remote-*-windows-setup.exe` installs for your user without admin rights; the `-portable.exe` runs straight from wherever you put it. The builds aren't code-signed, so SmartScreen warns the first time: **More info → Run anyway**.
- **macOS:** open the `-mac-arm64.dmg` (Apple silicon) or `-mac-x64.dmg` (Intel) and drag Chord Remote to Applications. It isn't notarized, so the first open is blocked: go to **System Settings → Privacy & Security** and click **Open Anyway**. If macOS calls the app damaged instead, run `xattr -dr com.apple.quarantine "/Applications/Chord Remote.app"`. macOS asks for microphone access the first time you press Start listening.

The desktop app keeps its own settings and taught voicings, separate from the browser version.

### Or run it in a browser

```sh
./serve.sh            # builds app/, serves this folder on http://localhost:8000 and opens the app
```

(or `node build.js`, then `python3 -m http.server 8000` here and open `http://localhost:8000/app/`). It has to come from localhost: YouTube refuses to embed in pages opened as files, and installing needs it too. Opening `app/index.html` straight from disk works for video files only.

**Install it as a web app.** With the page open from `serve.sh`, click **Install app** in the header (or the install icon at the right end of Chromium's address bar). Chord Remote then gets its own window and an entry in your app launcher. It keeps a copy of itself, so after that it starts without `serve.sh` running; you only need the server again to update. Keep port 8000: settings are stored per address, so a different port starts from defaults.

## First start

Press **Start listening** and keep your hands off the strings for a second and a half while it measures the noise. The first time, the app picks an audio interface over a built-in mic if it finds one. On a Scarlett Solo the instrument jack is **Input 1**; if the signal turns up on the other input, the app offers to switch.

The noise gate (the red tick on the level meter) sits 6 dB above that hands-off measurement, so the hum of a passive bass with your hands off counts as silence. **Measure noise** repeats the measurement; dragging the gate slider fixes the gate where you put it, and ticking **Auto gate** hands it back.

## Default gestures

Every gesture can be remapped (or switched off) from the menu under its footswitch. Clicking a footswitch runs its action, which is handy for testing.

| Gesture | Play it like | Does |
|---|---|---|
| Augmented triad | any root: C E G♯, E G♯ C… | Pause |
| Sus chord | a dominant sus heard from the bass up: the bass note plus its ♭7 and its 4th and/or 9th, no 3rd. F/G (G under F A C), C/D, G7sus4, Dm7/G, or just G C F | Play |
| Gliss down | pluck, then slide down at least a minor third within half a second | Back 5 s |
| Gliss up | pluck, then slide up at least a minor third | Forward 5 s |
| Diminished | dim triad or dim7 | Loop A–B: start, end, clear |
| Semitone cluster | two notes a semitone apart, struck together | Next speed (100 → 75 → 50 → 35 → 20 %) |

Keyboard: Space play/pause, ← → skip, L loop, S speed.

## Playing gestures so they register (and ordinary playing doesn't)

- **Mute the strings first.** A gesture only counts if about 150 ms of silence comes right before it. This is the main thing that stops ordinary playing along with the video from triggering anything; you can change the time or turn it off in Settings.
- **Strike it fresh and let it ring** for a moment. Each pluck or strum can trigger at most one command, and it has to be recognised within 0.65 s of the pluck; a chord strummed into one that's still ringing doesn't count.
- The bass note matters for sus: F/G triggers, F(add9) (the same four notes with F at the bottom) doesn't, and neither do plain sus2/sus4 triads.
- Separate play and pause chords are deliberate: a stray "play" while already playing does nothing.
- Play the semitone cluster above the 5th fret. Low down, the two notes are only a few hertz apart and hard to separate.
- If one of your voicings is unusual, use **Teach my voicing** under that switch and strum it once. Your version is matched alongside the built-in recogniser.
- The Hearing panel shows what the app thinks you played: chord name, notes, pitch classes and a 3-second pitch trace. If a gesture is recognised but blocked, it says why.

If you comp jazz voicings, watch the diminished switch: a m7♭5 or dominant chord with its root or 7th missing *is* a diminished triad, so remap or disable that gesture if it fires on you.

## How it works

`src/engine.js` (no dependencies, about 3 % of one CPU core) runs every ~21 ms:

1. **Level and onsets.** RMS level against a noise gate: 6 dB above the measured hands-off noise, or 10 dB above a floor that drops instantly to any quieter moment and creeps up by at most 0.25 dB/s (so nonstop playing can't drag it into the music), capped at −25 dB. An onset is a jump of 4.5 dB over the loudest of the previous three hops (low chords beat, so their level wobbles); strings struck within 200 ms join the same strum.
2. **Notes.** A Hann-windowed FFT over at most ~340 ms, restarted just after each pick attack so the click doesn't invent notes; the first look comes 100 ms (bass) or 80 ms (guitar) after the attack. Spectral peaks are interpolated, then a harmonic sieve picks the strongest note that has a real fundamental, removes its partials (keeping any excess above a smooth envelope for other notes) and repeats. A peak below the lowest note found, with its own octave partial present, is added as a quieter bass note, since nothing above can explain it (bright pickups leave the low root's fundamental weak).
3. **Chords.** Sus is checked on the notes from the bass up (♭7 plus 4th and/or 9th, no 3rd, and a ♭7 that is really the bass's own 7th harmonic doesn't count), once the window can separate a note a whole step below the bass (at most 200 ms). The other chords go through a pitch-class profile correlated against the command chords and 22 ordinary "decoy" chord types (single notes, double stops, triads incl. sus2/sus4, sevenths, pentatonic sets); a command has to beat every decoy by a margin. Either way it has to hold for 100 ms, follow silence, and come from a fresh pluck (two or more new notes after the first 150 ms make the pluck stale). If a confidently tracked pitch moved inside the window (a slide or a melodic step), chord commands are vetoed.
4. **Glissandos.** YIN pitch tracking on the newest ~32 ms, with octave-slip folding and short-dropout bridging. A gliss has to pass through the pitches in between (no single jump over 2.4 semitones), over confident frames, starting within 0.8 s of its pluck, without stopping on a note for more than 80 ms, and without the energy rising (a newly struck string, as in a strum climbing in thirds).

## Development

```sh
npm ci                        # once: Electron and electron-builder for the desktop app
npm start                     # build, then run the desktop app from source
npm run dist:linux            # dist/: AppImage and pacman package (the pacman one needs bsdtar, from libarchive-tools)
node build.js                 # src/ -> app/ (page with the engine inlined, typeface, manifest, icons, service worker)
python3 tools/make-icons.py   # redraw the web app and desktop icons
node test/run.js --n 10       # synthetic evaluation, bass and guitar (about 2 min per instrument)
node test/teach.js            # teaching a voicing
node test/run-wav.js take.wav bass   # run the engine over your own recording (16-bit WAV)
node test/trace-chord.js bass bassFinger 43,45,50   # frame-by-frame view of one voicing
python3 test/e2e.py           # real Chrome, fake microphone, local test video (see header for setup)
python3 test/pwa_check.py     # installable? controlled by the service worker? starts with the server stopped?
xvfb-run python3 test/desktop_e2e.py   # the packaged Linux app: fake microphone, local test video, single window
```

The desktop app (`desktop/main.js`) is the same page in an Electron window. It serves `app/` from a small web server inside the app on `127.0.0.1:47219`, because YouTube only embeds in pages with a web address and the microphone needs a secure origin, which 127.0.0.1 is. The port is fixed so settings are found again on the next start; if something else holds it, the app still starts, with default settings for that run.

**Releases.** Raise `version` in `package.json`, commit, then tag and push: `git tag v0.1.1 && git push origin main v0.1.1`. The **Desktop builds** workflow builds Linux, Windows and macOS packages and publishes them as a GitHub release. **Run workflow** on the Actions tab builds without publishing; the files are attached to the run.

`test/synth.js` makes plucked-string audio: pluck- and pickup-position comb filtering, per-harmonic decay, string stiffness, pick noise, 60 Hz hum and hiss. Last full run (12–20 trials per row, several timbres per instrument): on bass every command and every slide registered 100 %, on guitar 92–100 %. There were zero false triggers from 24 kinds of ordinary chords and double stops (including sus2/sus4 triads, F(add9), G9, Gm11 and root+♭7), from 1–2 semitone slides, legato runs, commands played without the silence first, or two minutes of continuous playing per instrument. Ordinary slides of 3–5 semitones right after a rest do trigger (one to three per two minutes of playing in the test streams); that's the price of a minor-third minimum. Very occasionally a quick two-note strum right after a rest reads as a slide. Chords act about 0.2–0.38 s after the strum, slides about 0.1–0.2 s after the slide starts. This is synthetic audio, so expect to adjust Sensitivity and Hold for your real instrument; `run-wav.js` on a recording of yourself is the fastest way to tune.

## Limits

- It controls only the video inside the app. To drive video on other sites, or Spotify and mpv, the engine needs another output. Options are a browser extension, or on Linux, MPRIS commands such as `playerctl play-pause` and `playerctl position 5-` from a small native wrapper.
- Some YouTube videos block embedding; the page says so when that happens.
- The Linux desktop app and Chrome are tested automatically. The Windows and macOS builds come out of CI without an automated test run; Firefox supports everything the page uses but hasn't been tested.
