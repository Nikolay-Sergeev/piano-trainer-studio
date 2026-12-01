# Backup and restore

Set `PIANO_BACKUP_DIR` to a private directory outside the live data directory. Prefer a separate storage volume when available. Run `scripts/backup.sh` daily with the same configuration as the live deployment. The defaults retain seven daily and four weekly backups. Each snapshot uses SQLite's online backup API under a write reservation and includes the referenced exact score and PDF bytes. The deployment environment file is copied when available. Treat snapshots as private because they contain password hashes, sessions and learning records.

```sh
scripts/backup.sh
scripts/restore.sh /path/to/backup/daily/SNAPSHOT /path/to/a/new-restore-directory
```

Restore verifies the database, foreign keys and SHA-256 of every referenced file. It requires a new destination. Start a test instance against that directory and confirm the intended score, PDF, mapping and practice history. For a real recovery, stop only Piano Trainer Studio, keep the old live directory, point `PIANO_DATA_DIR` to the verified restore path and restart. Revoke restored sessions by changing the account password with `set-password` when recovery could otherwise reintroduce a previously revoked session.
