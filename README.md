# Chord Feature

(Called Chord Remote up to version 0.4.)

A practice and transcription player in the spirit of Transcribe!: slow a recording down without changing its pitch, shift it into another key or tuning, mark its sections, measures and beats on the waveform, loop the hard bits, split it into vocals, drums, bass and the rest (or pull a part out with the EQ or the karaoke mix), and see which notes and chords are sounding. It adds one thing of its own: hands-free control from your instrument. An augmented triad pauses, a sus chord like F/G plays, a slide down jumps back, a slide up jumps forward, so the footswitches are things you play. Any switch can be set off by another chord instead, and a tuner sits next to them.

## Install

Download the file for your system from the repository's **Releases** page (or with the GitHub CLI, for example `gh release download -R gflatmaj7onaflat/chord-remote -p '*.pacman'`; the repository kept its old name).

- **Arch / Omarchy:** `sudo pacman -U chord-feature-*-linux-x64.pacman`. Chord Feature then shows up in the app launcher; install a newer file the same way to update, and `sudo pacman -R chord-feature` removes it. If Chord Remote is installed, pacman offers to replace it (answer yes).
- **Other Linux:** the `.AppImage` runs without installing (`chmod +x` it first). It needs FUSE 2, which is the `fuse2` package on Arch.
- **Windows:** `chord-feature-*-windows-setup.exe` installs for your user without admin rights; the `-portable.exe` runs straight from wherever you put it. The builds aren't code-signed, so SmartScreen warns the first time: **More info → Run anyway**.
- **macOS:** open the `-mac-arm64.dmg` (Apple silicon) or `-mac-x64.dmg` (Intel) and drag Chord Feature to Applications. It isn't notarized, so the first open is blocked: go to **System Settings → Privacy & Security** and click **Open Anyway**. If macOS calls the app damaged instead, run `xattr -dr com.apple.quarantine "/Applications/Chord Feature.app"`. macOS asks for microphone access the first time you press Start listening.

The desktop app keeps its own settings, taught voicings and per-recording work, separate from the browser version. Coming from Chord Remote, the first start of Chord Feature moves all of that across, with the kept stems and the downloaded stem model; quit Chord Remote first (Chord Feature says so if it's still open). On Windows and macOS, uninstall Chord Remote afterwards.

### Or run it in a browser

```sh
./serve.sh            # builds app/, serves this folder on http://localhost:8000 and opens the app
```

(or `node build.js`, then `python3 -m http.server 8000` here and open `http://localhost:8000/app/`). It has to come from localhost: YouTube refuses to embed in pages opened as files, and installing needs it too. Opening `app/index.html` straight from disk works for video files only.

**Install it as a web app.** With the page open from `serve.sh`, click **Install app** in the header (in a window narrower than about 1180 px it makes room for the rest of the bar, so use the install icon at the right end of Chromium's address bar instead). Chord Feature then gets its own window and an entry in your app launcher. It keeps a copy of itself, so after that it starts without `serve.sh` running; you only need the server again to update. Keep port 8000: settings are stored per address, so a different port starts from defaults.

## The track screen

Open an audio or video file (**Open…**, or drop it anywhere on the window), or paste a YouTube link. Files get everything below. YouTube doesn't let apps read its audio, so a YouTube video gets the speed presets, loops, markers, notes and gestures but no waveform, pitch, EQ, mix or note guessing; open the recording as a file for those.

**Speed and pitch.** 5–200 % speed with the pitch kept, ±36 semitones and ±50 cents of fine tuning, all at once if you like (Fx → Speed and Tuning, or the toolbar). **Find tuning** measures how far the recording sits from A = 440 and can retune playback to match your instrument. A reference tone plays any note.

**Waveform and markers.** S, M and B drop section, measure and beat markers at the playhead, while it plays or not. Sections are lettered and measures numbered; beats in between are filled in from each measure's beat count (click a marker to rename it or change its beats). Double-click the waveform to select from one mark to the next, drag to select anything, and the selection loops. The status bar shows the measure, beat, section and the tempo each measure implies. Ctrl+T adds a text note. Ctrl+Z undoes.

**Loops.** Fx → Loops stores the selection as a named loop and positions you want to return to.

**Licc, the lick library.** **Licc** in the toolbar's Mark group opens a panel of loops kept from any recording. **Add this loop** (or K, or a footswitch set to **Add the loop to Licc**, which doesn't open anything) keeps the current loop; a new lick lands at the bottom, named after the song and its range. Double-click a name to rename it, **New folder** makes a folder, and licks are dragged into folders (or moved with the ⋯ menu, which also renames and deletes them; deleting a folder sends its licks back to the bottom). The play button opens the lick's recording and loops it: YouTube links reload, the desktop app opens a file from where it was, and the browser asks you to find the file. The library is kept with the app's settings.

**Pedals.** **Tuner** and **Looper** in the toolbar (T and O, or footswitch actions) bring a pedal out at the bottom right of the window, over any screen; its own footswitch or × puts it away. They're drawn as bare die-cast aluminium pedals, a 1590BB tuner and a 1590A looper with 3PDT footswitches (rendered by `tools/render_pedals.py`).

The **tuner pedal** is on while it's out: gestures pause, except one set to put the tuner away, so that still works hands-free. The toggle on it picks the mode, and stays where you leave it. On **poly**, strum the open strings and every string shows at once: a column per string, the middle light for in tune (within 2.5 cents), and one to four lights up or down for sharp or flat (7, 14, 25 cents and beyond). Pick the strings under the pedal (guitar, guitar in drop D, bass with 4, 5 or 6 strings). On **mono** it's a one-note tuner, with the note and a needle of lights 6 cents apart. It follows the **Tuning reference** under Detection and stays on across screens until it's put away.

The **looper** works like TC Electronic's small Ditto Looper, and while it's out **Space is its footswitch** (the play key comes back when it's put away). Tap to record (LED red), tap to play (violet, dark for a moment at each turn of the loop), tap to overdub, tap to play again; double-tap to stop (the LED flashes violet: the loop is kept), tap to play it from the start. Hold the switch 1.5 s while it plays to undo the last overdub, and hold again to redo it; hold it while stopped, or double-tap and hold, to clear the loop. **Loop level** is the knob (drag it, scroll, or use the arrow keys). A loop can be five minutes long, overdubs are unlimited, it records the same input and channel as the gestures, plays on the output you picked, and it's kept when the app closes, like the pedal's memory. Overdubs are placed by the input and output delay the system reports, so they land where you heard the loop; Settings → Looper → **Overdub timing** nudges that if they come out early or late.

**Spectrum, notes and chords.** The pane under the waveform shows the spectrum of the selection (or of the last half second while playing) over a piano keyboard, the notes it hears and its best guesses at the chord, spelled the way the chord is written. **Notes** draws a piano roll of the whole recording. Note names follow the pitch shift, and Fx → Tuning can name them for B♭, E♭ and F instruments or for guitar and bass as written. Click a key to hear it.

**EQ and mix.** Fx → EQ is a 31-band graphic EQ (+12 to −30 dB) with presets such as **Bass alone**. Fx → Mix plays one channel on both speakers, a blend of the two, or **Karaoke**, which cancels what's panned to the centre (usually the lead vocal); Shift+L, Shift+C and Shift+R pick left, centre and right, Shift+S goes back to stereo, Shift+K toggles karaoke.

**Stems.** Fx → Stems → **Separate stems** splits a file into vocals, drums, bass and other (guitars, keys and the rest) with Demucs v4, in its fine-tuned four-network version (htdemucs_ft), on your own computer. The first time downloads the model (336 MB) from the Demucs author's Hugging Face page; after that it stays on the computer. On the processor it's slow: a 4-minute song took 30 minutes on the two-core test machine, and more cores cut that down; a graphics card is much faster. The status bar shows the progress and the time left, and you can keep working. Each stem then has a volume, **M** (mute) and **S** (solo, only this one); with every stem at full level you hear the recording itself, so nothing changes until you touch the mixer. Stems follow speed, pitch, loops, EQ and the stereo mix like the recording does, and come back instantly the next time you open the file (they're kept until they pass 6 GB in total; Settings → Stems shows the space and can delete them, or the model). **Notes from** in the spectrum pane points the spectrum, chord guess, piano roll and Find tuning at one stem: the bass stem makes bass lines much easier to read. Muting a stem, soloing one or going back to the full mix can also be footswitch actions or keys.

**Export.** **Export** saves the selection or the whole track as a WAV, with the speed, pitch, mix and EQ you're hearing (including your stem mix), or with stems, one file per stem. At 100 % speed and no pitch shift the file holds the samples exactly as they are.

**Projects.** Markers, loops, notes and the effects (speed, pitch, EQ, mix, volume and the stem mix) are saved for each recording automatically and come back when you open it again; a recording opened for the first time starts with the effects cleared. **Save** (Ctrl+S) writes them to a `.chordfeature` file you can move or share (`.chordremote` files from before the rename open too); opening one finds its recording again (the desktop app looks where it was and beside the project; the browser asks you to pick it).

**Keys.** The defaults follow Transcribe!: Space play/pause, Enter play the selection, Z play while held, ← → skip, Home/End, [ ] beats, Ctrl+[ ] measures, Alt+[ ] sections, Ctrl+1/2/4 speed 100/50/25 %, Ctrl+↑↓ speed, Alt+↑↓ pitch, Ctrl+← → zoom, L loop A–B, Ctrl+L loop on/off, Ctrl+M select measure, F effects. As on YouTube, 0 to 9 jump to the start, 10 % … 90 % of the track. K adds the loop to Licc, T brings the tuner pedal out or puts it away, O the looper (and while the looper is out, Space is its footswitch). Esc closes the effects panel, Licc and Settings, and goes back to the track screen from the Footswitches page. Clicking a button doesn't hand it the keyboard: Space and Enter go on playing and pausing (a button reached with Tab still takes them, as usual). Every key can be changed in Settings, where you can also pick the output device. The mouse wheel moves any slider under the pointer: a notch is one step, or a round share of a long range such as 5 % of Speed, and with Shift always one step. Over the EQ it raises or lowers the band under the pointer by 1 dB a notch.

**Colours.** Settings → Colours has Chord Feature (ink blue, the default), Dark, Akai MPC2000XL (grey case, rubber-grey buttons, green LCD screens with dark pixels, red LEDs), Daylight and High contrast, or Your own: eight colours to pick, with a warning when text or the playhead gets hard to read.

**Descriptions.** The explanations under headings start folded away, so the screens show controls only. The small triangle beside a heading (in the Fx panel, beside its tabs) shows them; they stay open until the app restarts. Warnings, such as a feature a YouTube video can't use, always show.

## Footswitches

The **Footswitches** tab sets up the gestures: input, level and noise gate, a tuner, what sets off each switch and what it does, detection settings and your own voicings. The gestures keep working while you're on the track screen, and the light in the header shows when one fires; click it to start or stop listening from any screen. In a window narrower than 960 px the light drops its words to keep the bar on one row (hover it to see what it's doing).

### First start

Press **Start listening** (or the light in the header) and keep your hands off the strings for a second and a half while it measures the noise. The first time, the app picks an audio interface over a built-in mic if it finds one. On a Scarlett Solo the instrument jack is **Input 1**; if the signal turns up on the other input, the app offers to switch.

The noise gate (the red tick on the level meter) sits 6 dB above that hands-off measurement, so the hum of a passive bass with your hands off counts as silence. **Measure noise** repeats the measurement; dragging the gate slider fixes the gate where you put it, and ticking **Auto gate** hands it back.

### Default gestures

Every gesture can be remapped (or switched off) from the menu under its footswitch. Clicking a footswitch runs its action, which is handy for testing.

| Gesture | Play it like | Does |
|---|---|---|
| Augmented triad | any root: C E G♯, E G♯ C… | Pause |
| Sus chord | a dominant sus heard from the bass up: the bass note plus its ♭7 and its 4th and/or 9th, no 3rd. F/G (G under F A C), C/D, G7sus4, Dm7/G, or just G C F | Play |
| Gliss down | pluck, then slide down at least a minor third within half a second | Back 5 s |
| Gliss up | pluck, then slide up at least a minor third | Forward 5 s |
| Diminished | dim triad or dim7 | Loop A–B: start, end, clear |
| Semitone cluster | two notes a semitone apart, struck together | Next speed (100 → 75 → 50 → 35 → 20 %) |

Other actions to map them to include half speed, back to the start, the next or previous section or measure, looping the current measure or section, jumping to a tenth of the track, muting or soloing a stem (say, your own part, for a play-along track), a beat marker at the playhead, adding the current loop to Licc, and bringing the tuner pedal or the looper out (or putting it away).

### Choosing the triggers

The name on each switch is a menu too: it picks what sets the switch off. The six gestures above are the defaults, and any switch can instead take a major, minor or sus2/sus4 triad, a 7th chord (dominant, major, minor, half-diminished, minor-major, augmented, augmented major), an add9 or minor add9, or two notes together (a whole tone, a minor or major third, a fourth or fifth, a tritone), all in any key and any voicing. The switch keeps its action. Picking a trigger that's already on another switch swaps the two, so each trigger is on one switch at most, and a built-in chord taken off every switch becomes an ordinary chord the recogniser ignores. In the menu, **(default)** marks a switch's own gesture once it has another, and **Restore the default triggers** under the board puts all six back. **Teach how I play it** works for any chord trigger.

Chords you play in songs anyway (major, minor, sus, dominant, major 7th, minor 7th, add9 and the two-note shapes) still need the silence first, but a phrase that starts with one after a rest will fire it; the app says so when you pick one. A chord made a trigger has to be played whole: each of its notes clearly heard, so a C minor triad doesn't set off a C minor 7th trigger through the B♭ in its overtones (on synthetic bright guitar it still did about once in 16 strums, when the E♭ was heard an octave high). Two triggers that share most of their notes, such as augmented and augmented 7th, make each other a little harder to hit.

### Tuner

**Tune** starts listening if needed and turns the gestures off while it's on: the note, how many cents sharp or flat, the frequency, and a row of lights 5 cents apart, with the middle one lighting when you're within 2.5 cents. It follows the **Tuning reference** under Detection (A = 430–450 Hz), reads from a five-string's low B (31 Hz) up to the 24th fret of a guitar's high E, and shows nothing for hum or strings below the noise gate. Leaving the Footswitches tab switches it off, so the gestures can't stay off by accident.

### Your voicings

**Add a voicing** opens a keyboard: click the notes you play (or press **Fill from my instrument** and strum it), name it if you like and choose what it does. A voicing is the exact stack of notes from the bass up, so E1 B1 G♯2 (1-5-10) fires for that shape and not for a close E major, another inversion or a different spread of the same chord. It works starting on any note unless you choose **Only these notes**. The editor warns when the shape is an everyday chord you'd play in songs, and a voicing of the same chord as a built-in switch takes over for that exact voicing while the switch still catches the others.

**Jump, then play a note** skips through the track hands-free: play the voicing (or gesture) set to it, then within 2 seconds pluck one note. E is the start, F 10 %, F♯ 20 % and so on up to C♯ for 90 %, the same as frets 0 to 9 on the E string, in any octave; D and D♯ do nothing. The header light blinks while it waits, and a gesture played instead cancels the jump.

### Playing gestures so they register (and ordinary playing doesn't)

- **Mute the strings first.** A gesture only counts if about 150 ms of silence comes right before it. This is the main thing that stops ordinary playing along with the video from triggering anything; you can change the time or turn it off in Settings.
- **Strike it fresh and let it ring** for a moment. Each pluck or strum can trigger at most one command, and it has to be recognised within 0.65 s of the pluck; a chord strummed into one that's still ringing doesn't count.
- The bass note matters for sus: F/G triggers, F(add9) (the same four notes with F at the bottom) doesn't, and neither do plain sus2/sus4 triads.
- Separate play and pause chords are deliberate: a stray "play" while already playing does nothing.
- Play the semitone cluster above the 5th fret. Low down, the two notes are only a few hertz apart and hard to separate.
- If the way you play one of the switch chords is unusual, use **Teach how I play it** under that switch and strum it once (taught chords stay taught if you move them to another switch, and **Taught chords** lists them). Your version is matched alongside the built-in recogniser. For a trigger that is one exact voicing, add it under Your voicings instead.
- The Hearing panel shows what the app thinks you played: chord name, notes, pitch classes and a 3-second pitch trace. If a gesture is recognised but blocked, it says why.

If you comp jazz voicings, watch the diminished switch: a m7♭5 or dominant chord with its root or 7th missing *is* a diminished triad, so give that switch another trigger or switch it off if it fires on you.

## How it works

**Playback.** A file is decoded in full and played through [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) (a phase-vocoder time-stretch running in an AudioWorklet), then the stereo mix, the EQ and the volume; a video's picture follows the audio. Two changes to the library's web wrapper are applied at build time (`tools/patch-stretch.js`), both measured with test tones: during continuous playback it is fed new input instead of re-seeking every 128 samples, which had put every frequency about 0.4 Hz sharp (14 cents on a low A), and pitch shifts are done by resampling the input and stretching by the matching extra amount, since the library's own transposition came out 4–20 cents sharp on low notes. With both, test tones from 41 Hz to 1 kHz come out within 0.2 cents at every speed and shift tried. Below about 50 % speed the stretch blurs each moment's pitch slightly on purpose, as slow-downs do; shifting up asks it for more stretch, so a big shift up at a low speed blurs a little more.

**Stems.** Demucs is Meta AI's music source separation model; htdemucs_ft is a bag of four Hybrid Transformer Demucs networks, each fine-tuned for one stem. `tools/demucs/export.py` exports the network (everything between the STFT and the inverse STFT) from demucs 4.1's own code to ONNX with every weight left out, plus a manifest of where each weight goes; the app ships that 1 MB graph and fills in the official weights at run time from the safetensors files on huggingface.co/adefossez/HTDemucs-ft (pinned to one revision, checked for the right architecture, shapes and size). `src/js/demucs.js` does the rest the way demucs' `apply_model` does: the track normalised as a whole, a quarter-second shift, 7.8 s chunks overlapping by a quarter and cross-faded with triangular weights, the STFT and inverse STFT as `torch.stft` computes them, and each network's waveform and spectrogram outputs added. Compared with demucs itself in PyTorch on the same weights, the result is 75–90 dB apart with ONNX Runtime's native kernels and 50–60 dB apart with the WebAssembly ones the app uses (rounding: inaudible, and far below the separation's own errors). ONNX Runtime Web runs it in a worker: on the graphics card through WebGPU when a real one is there (software renderers are skipped, and a card's first chunk is checked against the processor's result the first time it's used; if it differs or fails, the separation carries on on the processor), otherwise in WebAssembly on all but one of the processor's threads. The desktop app switches on the threads (a web page only gets them when cross-origin isolated, which would break the YouTube player) and WebGPU on cards Chrome hasn't enabled it for on Linux. The stems are kept as 16-bit files in the app's private storage; playback runs them through a second, eight-channel stretch node driven together with the recording's.

**Notes and chords.** A Welch-averaged spectrum (16384-point FFT on a half-rate mono copy) is peak-picked, a harmonic sieve guesses the notes (strongest fundamental first, removing its overtones), and the notes' pitch classes are matched against 30 chord types, with slash chords for a foreign bass. Tuning is the circular mean of the peaks' deviation from the A = 440 grid. The piano roll runs the note guesser every 50 ms in a worker.

**Gestures.** `src/engine.js` (no dependencies, about 3 % of one CPU core) runs every ~21 ms:

1. **Level and onsets.** RMS level against a noise gate: 6 dB above the measured hands-off noise, or 10 dB above a floor that drops instantly to any quieter moment and creeps up by at most 0.25 dB/s (so nonstop playing can't drag it into the music), capped at −25 dB. An onset is a jump of 4.5 dB over the loudest of the previous three hops (low chords beat, so their level wobbles); strings struck within 200 ms join the same strum.
2. **Notes.** A Hann-windowed FFT over at most ~340 ms, restarted just after each pick attack so the click doesn't invent notes; the first look comes 100 ms (bass) or 80 ms (guitar) after the attack. Spectral peaks are interpolated, then a harmonic sieve picks the strongest note that has a real fundamental, removes its partials (keeping any excess above a smooth envelope for other notes) and repeats. A peak below the lowest note found, with its own octave partial present, is added as a quieter bass note, since nothing above can explain it (bright pickups leave the low root's fundamental weak).
3. **Chords.** Sus is checked on the notes from the bass up (♭7 plus 4th and/or 9th, no 3rd, and a ♭7 that is really the bass's own 7th harmonic doesn't count), once the window can separate a note a whole step below the bass (at most 200 ms). The other chords go through a pitch-class profile correlated against the command chords and 22 ordinary "decoy" chord types (single notes, double stops, triads incl. sus2/sus4, sevenths, pentatonic sets); a command has to beat every decoy by a margin. Either way it has to hold for 100 ms, follow silence, and come from a fresh pluck (two or more new notes after the first 150 ms make the pluck stale). If a confidently tracked pitch moved inside the window (a slide or a melodic step), chord commands are vetoed.
4. **Glissandos.** YIN pitch tracking on the newest ~32 ms, with octave-slip folding and short-dropout bridging. A gliss has to pass through the pitches in between (no single jump over 2.4 semitones, and at most 1.2 semitones per 21 ms frame while it climbs: the pitch window smears a fast hammer-on, or a new note plucked a third away, across two frames of 1.3 semitones or more, while a slide moves a fret at a time; slides faster than about a fret every 20 ms are missed for that reason), over confident frames, starting within 0.8 s of its pluck, without stopping on a note for more than 80 ms, and without the energy rising (a newly struck string, as in a strum climbing in thirds).
5. **Your voicings.** Every picked note has to be found at its interval above the lowest note, and no other note may be clearly present (weak leftovers an octave, a twelfth or two octaves above a voicing note are allowed). A note whose fundamental is weak can be reported an octave high and fake a different voicing, so a match is distrusted when a voicing note has an unexplained spectral peak an octave below it, and low voicings wait until the window can separate notes a whole step apart (at most 250 ms); meanwhile built-in chord gestures hold off on that strum. Then the usual hold, silence and fresh-pluck rules apply. On synthetic audio (20 takes per row, random keys and timbres) the picked voicings fired 100 % of the time on bass and 85–100 % on guitar, other stackings of the same chords fired a voicing once in 250 tries, and a fixed voicing never fired a whole tone away.
6. **Other triggers.** A chord picked as a switch's trigger joins the command chords and leaves the decoys, and a built-in chord taken off every switch becomes a decoy. Besides the score and margin, a non-built-in trigger must be played whole: each of its notes heard as a note at least half as loud as the loudest, where a note sitting exactly on a lower note's 3rd, 5th, 6th or 7th harmonic only counts if it's as loud as a played note (three quarters of the loudest). Without that, a chord's overtones fill in a 7th and a triad fires its own 7th chord. `test/triggers.js` checks a minor 7th, half-diminished, major, major 7th, major third, tritone, fourth/fifth and augmented 7th as triggers against their neighbours on bass and guitar.
7. **Jump notes.** After the jump gesture, the next pluck's pitch class comes from at least four confident YIN frames in its first 400 ms agreeing on the same note; octave errors don't matter. That read the right note 80 times in 80.

**Looper.** `src/js/looper.js` runs in an AudioWorklet on the input's audio clock. A press is placed at the moment it was made (the frame that was leaving the speakers then, from the context's output timestamp), and input frame f holds what was played R frames earlier, R being the round trip the system reports (input, processing and output latency, plus the Overdub timing setting). Takes and overdubs are written from a 2.7 s history, 120 ms behind live, so a press that reaches the audio thread late still starts or stops exactly where it was made; an overdub lands where the loop was heard while it was played. Playback runs in phase with the press that ended the first take, the loop point is crossfaded over 6 ms with what was played just after it, and the last overdub is kept apart for undo and redo. `test/looper.mjs` plays it clicks: the loop repeats to the sample, overdubs land to the sample at round trips of 6, 31 and 83 ms, a press 190 ms late still starts the take where it was made, and the footswitch's taps, double taps and holds come out as the pedal's.

**Strum-all tuning.** `src/js/polytune.js` looks for each string in narrow bands (±70 cents) around its fundamental and next harmonic or two in a 1.4 s spectrum (Hann window, peaks refined on the log magnitude), every 100 ms; a new strum restarts the window. A clean fundamental is trusted first; a peak sitting where a lower string's harmonic falls is used only when the band has nothing else, and is marked as shared. That's the limit of reading a strum: in standard tuning the B and high E strings (and drop D's D3) share their partials with the low strings, and when they're within about 5 cents of those harmonics no spectrum can split them. On synthetic strums, strings with a band of their own read within 3 cents (bass strings within 2); with the low strings in tune, the shared ones read within 6, and plucking one alone gives the exact reading. It takes 5 to 8 % of a core while the pedal is out.

**Tuner.** `src/js/tuner.js` uses McLeod's pitch method on the last 170 ms (8192 samples at 48 kHz) every 40 ms: the normalised square difference function via an FFT autocorrelation, the first key maximum within 90 % of the highest, refined with a parabola. A stiff string's upper partials run sharp of whole multiples (bass strings most), which pulled readings of a bright low B up to 7 cents sharp, so the reading shown comes from the window low-passed at 4.5 times the note's pitch (two biquads, run on every sample so they're settled), leaving the first few partials, which is what the ear judges. The unfiltered window names the note and moves the filter when the note is more than three quarters of an octave from it; a filtered reading is shown only when it agrees on the note, and a new note only once three readings agree (the first windows hold the pick's attack). The median of the last five steadies it, and the noise gate (the one the gestures use) keeps hum and muted strings blank. On sines from 31 Hz to 1.3 kHz it's within 0.03 cents; on synthetic plucks it named the right note every time (66 on bass from low B, 44 on guitar up to E6) and came within 2 cents of the string's first partial on bass and 0.7 on guitar; through a run from low B up to E5 and back, each note's first reading was within 4 cents. Two analyses every 40 ms take about 8 % of a core while it's on.

## Development

```sh
npm ci                        # once: Electron and electron-builder for the desktop app
npm start                     # build, then run the desktop app from source
npm run dist:linux            # dist/: AppImage and pacman package (the pacman one needs bsdtar, from libarchive-tools)
node build.js                 # src/ -> app/ (bundled script, patched stretch library, typeface, manifest, icons, service worker)
python3 tools/make-icons.py   # redraw the web app and desktop icons: the handwritten character, traced as pen strokes
                              # in the script, in MPC2000XL mint on cream (needs rsvg-convert)
python3 tools/render_pedals.py  # re-render the tuner and looper (src/pedals) and print their positions for app.css (about a minute)
node test/run.js --n 10       # synthetic evaluation, bass and guitar (about 2 min per instrument)
node test/analysis.js         # note, chord and tuning guesses on synthesized chords
node test/thirds.js --n 20    # fast thirds and fourths (hammered, plucked twice, across strings) mustn't read as
                              # slides, and slides of a third must (about 4 min)
node test/voicings.js --n 20  # your voicings, jump notes and capturing on synthetic bass and guitar (about 3 min)
python3 test/track_e2e.py     # the track screen in real Chrome: speed and pitch measured on the output, markers,
                              # loops, projects, spectrum, EQ, mix, export, video sync, keys, colours
python3 test/jump_e2e.py      # a voicing picked on the keyboard arms a jump, through a fake microphone
                              # (node test/make-jump-wav.js e2e/jump.wav first)
node test/teach.js            # teaching a voicing
node test/run-wav.js take.wav bass   # run the engine over your own recording (16-bit WAV)
node test/trace-chord.js bass bassFinger 43,45,50   # frame-by-frame view of one voicing
python3 test/e2e.py           # real Chrome, fake microphone, local test video (see header for setup)
python3 test/pwa_check.py     # installable? controlled by the service worker? starts with the server stopped?
python3 test/gestures_ui_e2e.py   # choosing triggers, the tuner (fake microphone playing a bass) and the folding
                              # descriptions in Chrome; makes e2e/tuner.wav with test/make-tuner-wav.js if missing
python3 test/pedals_e2e.py    # Licc, the new footswitch actions, the looper on Space and the tuner pedal on a
                              # strummed five-string (e2e/strum.wav, made by test/make-strum-wav.js if missing)
python3 test/topbar_e2e.py    # the top bar stays one row from 1440 px down to 800, every word inside its button
xvfb-run python3 test/desktop_e2e.py   # the packaged Linux app: fake microphone, local test video, single window
npm run test:stems            # stem separation's STFT, chunking and weight reading
npm run test:triggers         # other chords as switch triggers, on synthetic bass and guitar (about 8 min)
npm run test:tuner            # tuner accuracy on sines and plucks, low B to E6, and strum-all tuning on strums
npm run test:looper           # the looper's audio thread and footswitch, simulated sample by sample
python3 test/stems_e2e.py     # separating, the mixer, notes from a stem, exporting stems, the kept model (Chrome)
xvfb-run python3 test/desktop_stems_e2e.py   # the same in the packaged app: threads, no software GPU
xvfb-run python3 test/desktop_migrate.py     # the packaged app carries Chord Remote's settings folder over
```

The stems tests use stand-in weights in the official format (random values, made by `tools/demucs/reference.py weights /tmp/fakehf/hf`, which needs PyTorch and demucs as described in `tools/demucs/export.py`) from a local stand-in for Hugging Face. To check the separation against Demucs itself: `python tools/demucs/reference.py stems 20 /tmp/ref/s20 /tmp/fakehf/hf`, then `node --no-warnings test/stems_ref.mjs /tmp/ref/s20 /tmp/fakehf/hf`. `python tools/demucs/export.py` remakes `src/stems/`.

The desktop app (`desktop/main.js`) is the same page in an Electron window. It serves `app/` from a small web server inside the app on `127.0.0.1:47219`, because YouTube only embeds in pages with a web address and the microphone needs a secure origin, which 127.0.0.1 is. The port is fixed so settings are found again on the next start; if something else holds it, the app still starts, with default settings for that run.

**Releases.** Raise `version` in `package.json`, commit, then tag and push: `git tag v0.2.1 && git push origin main v0.2.1`. The **Desktop builds** workflow builds Linux, Windows and macOS packages and publishes them as a GitHub release, with whatever built if one system fails (re-run the failed job to add its file). If the tag doesn't start a run, `gh workflow run release.yml --ref v0.2.1` does. **Run workflow** on a branch builds without publishing; the files are attached to the run, one artifact per package.

`test/synth.js` makes plucked-string audio: pluck- and pickup-position comb filtering, per-harmonic decay, string stiffness, pick noise, 60 Hz hum and hiss. In the latest run (`--n 10`, several timbres per instrument) every command and slide registered every time on bass; on guitar the augmented triad registered 8 times in 10 and everything else every time. Nothing fired from 24 kinds of ordinary chords and double stops (including sus2/sus4 triads, F(add9), G9, Gm11 and root+♭7), from 1–2 semitone slides, legato runs or commands played without the silence first. Two minutes of continuous guitar playing fired nothing; the same on bass produced one stray augmented chord (earlier runs with other random takes produced none). Ordinary slides of 3–5 semitones right after a rest can trigger (none to three per two minutes of playing in the test streams); that's the price of a minor-third minimum. Very occasionally a quick two-note strum right after a rest reads as a slide. Fast thirds and fourths, 50–200 ms apart and hammered, plucked twice on one string or played across two, read as a slide 125 times in 720 tries before the per-frame limit and in none of the same 720 after it (`test/thirds.js --n 30`), with every real slide of three or five semitones still caught. Chords act about 0.2–0.4 s after the strum, slides about 0.1–0.2 s after the slide starts. This is synthetic audio, so expect to adjust Sensitivity and Hold for your real instrument; `run-wav.js` on a recording of yourself is the fastest way to tune.

## Limits

- YouTube videos get speed, loops, markers, notes and gestures only (see above), and YouTube rounds speeds to its own steps (25 % to 200 %).
- Files over about 900 MB open in a simple mode without the waveform, pitch shift or analysis.
- The gestures control only the player inside the app. To drive video on other sites, or Spotify and mpv, the engine needs another output. Options are a browser extension, or on Linux, MPRIS commands such as `playerctl play-pause` and `playerctl position 5-` from a small native wrapper.
- Some YouTube videos block embedding; the page says so when that happens.
- Stems need the recording as a file (not YouTube). Separating takes memory: Chrome used up to about 4 GB in all while separating a 4-minute song, and the loaded stems take about 4× the recording's decoded size. In a browser without cross-origin isolation (the usual case) the processor version runs on one thread only, so there the desktop app or a WebGPU-capable browser is much faster. GPU separation is checked in Chrome's software renderer on a scaled-down network (it matched PyTorch to 125 dB); it hasn't been run on a real graphics card in testing.
- The Linux desktop app and Chrome are tested automatically. The Windows and macOS builds come out of CI without an automated test run; Firefox supports everything the page uses but hasn't been tested.

## Third-party code and fonts

- Signalsmith Stretch 1.3.2, © 2022 Geraint Luff / Signalsmith Audio Ltd., MIT licence (`src/vendor/SignalsmithStretch-LICENSE.txt`); the web wrapper is patched as described above.
- PP Kyoto Medium, © 2023 Pangram Pangram (designed by Caio Kondo), the app's typeface, bundled unchanged. It is not open source: Pangram Pangram's licence decides where it may be used, so check it before giving the app, or this repository, to anyone else.
- Archivo, SIL Open Font License 1.1 (`src/fonts/OFL.txt`), for figures and anything PP Kyoto lacks.
- ONNX Runtime Web 1.31.1, © Microsoft Corporation, MIT licence (`src/vendor/onnxruntime-LICENSE.txt`).
- Demucs (the network in `src/stems/htdemucs.onnx`, exported without weights), © Meta Platforms, MIT licence. The htdemucs_ft weights aren't part of Chord Feature: the app downloads them from the Demucs author's Hugging Face repository when you first separate stems. Their terms are less clear than the code's (the original release called the pretrained models research use, following the MUSDB training data), so check them before building anything you sell on them.
