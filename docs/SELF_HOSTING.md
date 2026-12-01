# Self-hosting Piano Trainer Studio

The compatibility baseline is upstream `v1.61` at `3b9bf0a7464e181a93a6601fd229b6618d11da44`. The fork maintains its self-hosting work on `main`; `upstream` points to `ztbishop/piano-trainer-studio`.

## Implementation plan

1. Serve the original frontend over a private HTTPS origin. Confirm that MIDIWeb trusts the local CA, reads real USB MIDI from the Casio, runs the existing practice modes and can round-trip a secure cookie and a disposable test upload. Record browser and physical-device results separately.
2. After device acceptance, add local sign-in and versioned SQLite storage. Keep MusicXML/MXL bytes and PDF files on disk and reuse upstream score IDs, library and backup semantics where possible. Keep MIDI, playback and rendering in the browser.
3. Improve the iPad practice layout around the existing trainer. Add server-backed progress, recoverable attempt uploads, and the last practice configuration.
4. Verify data across container recreation, run the storage and musical regressions, and restore an integrity-checked backup in isolation.

## Production deployment

Copy `.env.example` to `.env`, configure the HTTPS origin and Caddy's existing Docker network, then make the file private. `PIANO_DATA_DIR` must be writable by the container's UID 1000. Build and start with `scripts/deploy.sh`. Install the host-specific copy of `deploy/edge.caddy`, validate Caddy and reload, then add the dedicated LAN DNS record. The app publishes no direct port and uses the existing internal CA. Configure `PIANO_DOCKER_LOCK` to the host's shared deployment lock where applicable.

Create the owner account using standard input so the initial password stays out of command history. Supply at least 12 characters.

```bash
read -rs -p 'Initial password: ' piano_password
printf '%s' "$piano_password" | docker compose exec -T piano node server/admin.mjs create-user owner
unset piano_password
```

Use the same command with `set-password` for account recovery. For updates, stage a reviewed source revision and carry forward the deployment configuration. `scripts/update.sh` takes a backup before updating the selected stack. To roll back, keep the previous image and set `PIANO_REVISION` to that revision, then use `docker compose up -d --no-build --wait piano` under the shared lock. Review database migration compatibility before rolling back.

[Server storage and migration](SERVER_STORAGE.md) · [Backup and restore](BACKUP_RESTORE.md) · [iPad setup](IPAD_SETUP.md)

## Compatibility deployment

Set `PIANO_CADDY_NETWORK` to the host's existing Caddy Docker network. Run `docker compose -f deploy/compatibility/compose.yaml up -d --build --wait` from the repository root. The preview publishes no host ports. In a copy of `deploy/compatibility/edge.caddy`, replace `piano.example.lan` with the intended LAN hostname. Validate and reload the dedicated route using the host's existing Caddy procedures. Add the corresponding local DNS record. Preserve a Caddy configuration backup and make server changes under the shared deployment lock.

The preview serves upstream application assets, with a browser policy restricting scripts and network requests to the site. Its separate compatibility page checks a disposable cookie and a small file request in memory. Upstream's library remains in the current browser profile. Use bundled demos and the diagnostic file until account-backed storage is available.

To remove the preview, remove its marked Caddy block, validate and reload Caddy, remove its dedicated local DNS record, set `PIANO_CADDY_NETWORK`, and run `docker compose -f deploy/compatibility/compose.yaml down`. Keep the prior configuration backup.

Physical iPad and Casio acceptance is scheduled against the completed release at the owner’s request.
