# Captured live public source

Read `manifest.json` for systemd roles, resolved paths and per-file SHA256 hashes.
Source captured read-only on 2026-12-27. Root code is the latest development tree;
this directory retains older live variants without reverting newer TON integration.
No runtime configuration or private data was read by the source capture.

To reconstruct a recorded tree, copy its exact resolved-directory key from `trees`:

```bash
python3 scripts/materialize-live-source.py --tree /exact/path/from/manifest --output build/live-source-review
```

`blobs/` is content-addressed public source, not a dependency or runtime-data archive.
Unchanged files are reconstructed from the Git baseline commit (normal clone history
is required). The selected path scope is documented in `scripts/audit-live-source.py`.
The Rust executable itself is not source and is covered only by private instance backup.
