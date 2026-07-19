# Sideloading this fork on Joseph's iPhone (free Apple ID)

Branch `josephs-build` = upstream main + `feat/plan-subscription` + `feat/plan-prescribed-weights`.

## One-time Mac setup (blockers found 2026-07-19)
1. Install **Xcode** from the App Store (only Command Line Tools are present), then:
   `sudo xcode-select -s /Applications/Xcode.app` and accept the license.
2. CocoaPods is not installed; `npx expo run:ios` installs pods automatically via
   `npx pod-install` (or `brew install cocoapods` if that fails).
3. Node 22 (installed via nvm): `nvm use 22`.

## Build to the phone
```sh
cd ~/Projects/LiftLog && git checkout josephs-build
cd app && npm install
npx expo prebuild -p ios        # already run once; safe to re-run
npx expo run:ios --device --configuration Release
```
- First run: open `app/ios/LiftLog.xcworkspace` in Xcode once → Signing & Capabilities →
  Team = your personal Apple ID team; change the bundle identifier to something unique
  (e.g. `com.jojobird6.liftlog`). Free-team note: if a capability (e.g. HealthKit) blocks
  signing, remove it from Signing & Capabilities — not needed for the coaching flow.
- On the phone: Settings → General → VPN & Device Management → trust the developer cert.
- Free provisioning expires every **7 days** — re-run the `expo run:ios` command weekly.

## After first launch
1. Settings → Export, Backup, and Restore → **Restore data** → use the newest
   `.liftlogbackup.gz` from the server (`/mnt/user/appdata/liftlog-sync/data/backups`,
   or trigger a fresh backup from the stock app first, then AirDrop the file).
2. Re-set **Automatic Remote Backup**: endpoint `https://liftlog.etoileaccess.com/backup`
   + API key from `liftlog-sync/config.env`.
3. Set **Plan sync** (new): endpoint `https://liftlog.etoileaccess.com/plan`, no API key
   needed, tap **Sync now**. Delete the old manually-imported plan; keep the synced one
   active. The Safari bookmark is then obsolete.

## Keeping up with upstream
```sh
git fetch upstream
git checkout josephs-build && git rebase upstream/main
```
(Resolve conflicts in the two feature commits if upstream touched the same files.)
