# iPad and Casio compatibility checklist

Use a USB data cable to connect the powered Casio CDP-S110 directly to the iPad. Open the LAN trainer in [MIDIWeb Browser](https://apps.apple.com/app/midiweb-browser/id6757226617). If iPadOS does not already trust the LAN CA, use the existing server CA installation process and enable full trust for that CA in Settings. Stop at any certificate warning and record its wording.

1. Open the trainer over HTTPS. In Settings, choose the Casio input and 88 keys. Leave piano MIDI output disabled.
2. Sign in and open the MIDI indicator. Check that the input name appears, then play A0 and C8 and confirm notes 21 and 108. Play a chord and repeated pitches. Check note releases and the sustain pedal. Play each of the 88 keys to verify the whole range.
3. Open Library and upload a disposable MusicXML or MXL from Files. Reload, reopen the score and check that it is also visible from another signed-in browser.
4. In Wait for Me, deliberately play a wrong note and confirm feedback appears while the cursor stays put. Play the required notes, then try a partial chord followed by its remaining notes and a passage with repeated pitches. In Realtime, check tempo, the metronome and count-in. Try left- and right-hand selection, a loop and Speed Trainer.
5. Try fullscreen in MIDIWeb, rotate the iPad, suspend and resume, then unplug and reconnect the piano. Record any lost audio, MIDI, cursor position or incomplete note releases.

Record the iPadOS and MIDIWeb versions, connection type, and pass/fail for the above. Physical MIDI, audible timing and MIDIWeb fullscreen remain pending until checked on the actual iPad and Casio.
