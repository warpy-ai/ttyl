# Releasing ttyl

A release is a `v*` tag. `.github/workflows/release.yml` builds every
platform with `scripts/release-build.sh` and attaches the results to the
GitHub release for that tag.

## Updates

The app checks `https://github.com/warpy-ai/ttyl/releases/latest/download/latest.json`
(About → Updates, and at launch when General → "Install updates
automatically" is on). It installs a bundle only if the bundle's signature
matches the public key built into the app. Until that key exists, the
app's Updates row reads "Updates need a signed release" and the automatic
switch stays off.

### One-time setup

1. Make the key pair on your Mac. Choose a password when asked.

   ```sh
   cd app
   bunx tauri signer generate -w ~/.tauri/ttyl-updater.key
   ```

   This writes `~/.tauri/ttyl-updater.key` (private) and
   `~/.tauri/ttyl-updater.key.pub` (public).

2. Back up the private key and its password somewhere safe, such as your
   password manager. If you lose it, apps already installed can never
   update again; everyone would have to download the next version by hand.

3. Put the public key in the app. In `app/src-tauri/tauri.conf.json`,
   replace `TTYL_UPDATER_PUBLIC_KEY_UNSET` in `plugins.updater.pubkey` with
   the whole contents of `~/.tauri/ttyl-updater.key.pub` (one line), then
   commit it. The public key is safe to publish.

4. Give the workflow the private key:

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/ttyl-updater.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   ```

### Each release

1. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`. The version
   comes from the tag.
2. With the secrets set, each build also signs its update bundle:
   `ttyl_<version>_<arch>.app.tar.gz` on macOS, the `.AppImage` on Linux
   and the `-setup.exe` on Windows, each with a `.sig` beside it. The
   publish job then writes `latest.json` from those
   (`scripts/updater-manifest.ts`) and attaches it.
3. Check the feed:

   ```sh
   curl -sL https://github.com/warpy-ai/ttyl/releases/latest/download/latest.json
   ```

   It should list `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64`,
   `linux-aarch64`, `windows-x86_64` and `windows-aarch64`.

### Release notes

Every release carries a short human note above the generated PR list: what
changed for a user, and one GIF or screenshot. The workflow writes the
"Install" section and the generated list; you add the note on top.

1. Copy `docs/RELEASE-NOTES-TEMPLATE.md` to a scratch file, fill it in and
   delete the comments. Say only what the release does today.
2. Upload the GIF or screenshot first: drag it into the release editor
   (or a draft comment) to get its URL, and put that URL in the note.
   Do this before step 3, because the note is published as-is.

3. When the workflow has published the release, put the note first:

   ```sh
   TAG=v0.2.0
   gh release view "$TAG" --json body -q .body > /tmp/generated.md
   cat /tmp/human.md <(echo) /tmp/generated.md > /tmp/notes.md
   gh release edit "$TAG" --notes-file /tmp/notes.md
   ```

4. Open the release page and check the GIF or screenshot shows.

Run step 3 once per release. Running it twice puts the note in twice.

Once a month, write a "what shipped" post in `site/src/blog/posts/` (EN and
`pt-BR/`) from the month's release notes.

### What to expect

- The first release that carries the public key has to be installed by
  hand. Copies built before it have no key, so they can't verify anything.
- A prerelease tag (`v0.2.0-beta.1`) is never "latest", so installed apps
  don't see it.
- On Linux only the AppImage updates itself. The `.deb` and the Arch
  package update through the package manager.
- Without the secrets, the release builds exactly as before: no `.sig`
  files and no `latest.json`.
