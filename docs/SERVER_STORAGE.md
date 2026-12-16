# Server storage

The server is authoritative on an authenticated origin. Browser-only upstream hosting still uses IndexedDB. Uploaded XML and MXL bytes are immutable, addressed by SHA-256, and served through authorized endpoints. A score copy can reference identical bytes under a distinct stable ID. A saved score can reference a shared PDF with its own measure mapping and repeat assignments. The browser sends the original compressed MXL to the existing renderer.

The signed-in library saves [Audiveris positions](COMPANION_PDF.md#optional-audiveris-highlights), unresolved suggestions, measure box, beat guide and automatic note visibility and the scan fingerprint with each PDF attachment. Clearing measure boxes keeps independent note positions. Existing attachments without highlights remain usable. Run automatic conversion through the desktop launcher. On the LAN, you can import an Audiveris MXL or restore a library backup with the reviewed positions.

SQLite holds users, sessions, folders, score metadata, score preferences and practice attempts. A versioned migration enables foreign keys and WAL. File writes use a staged, synced rename before the SQLite commit. Deleting the final reference releases the corresponding file. On startup the server reconciles orphaned files. The expected topology is one app process per data directory.

Score uploads allow 12 MiB and PDF attachments allow 20 MiB. Atomic library merges have a 56 MiB JSON limit. For a larger migration, export and import existing folders individually. XML is parsed without external DTD resolution. Internal DTD subsets are rejected. MXL entry paths, entry count and expansion are bounded. Source metadata is presented as text. Timing accuracy is intentionally omitted from the first scoring version. Note accuracy separates wrong key presses from missed required notes. The progress dashboard treats a completed attempt with at least 90% note accuracy as a successful tempo.

## Practice review and Progress

**Progress** uses the server’s practice records, including interrupted sessions. **Practice history** keeps the last 50 completed MIDI attempts for the signed-in account in this browser. Clearing that list leaves Progress intact. A full library export includes the review list and saved loops. A folder export includes just the relevant loops. Importing practice data leaves existing loops in place and does not add attempts to Progress.

A suggested loop is temporary. **Save this loop** changes the saved range. **Return to previous loop** restores the prior switch and range. While trying a suggestion, Resume and backups keep the saved range.

## Move an existing browser library

1. On the old origin, open Scores and choose **Backup Library**. Export Settings separately for user preferences and hand/voice assignments.
2. Sign in to the server and choose **Library → Import Library (Merge)**. Review duplicate matches, intentional copies and PDF attachments before importing. If another client updates the library while the preview is open, reopen the preview.
3. Import the old Settings backup in trainer Settings if desired. Check that the library and attachments open in a second signed-in client. Old browser data remains in its original browser profile.

The app keeps the score open during a connection interruption. Finished attempts wait in a browser-local queue under the account ID and retry on reconnect. Static assets may be cached, while signed-in pages, API responses, accounts and private score files are fetched directly. Cross-device recovery depends on the server acknowledging the save.
