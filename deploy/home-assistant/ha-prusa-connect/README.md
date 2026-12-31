# ha-prusa-connect

Run your fork as an app on Home Assistant OS. This app is built on Prusa
Connect by Prusa Research. It includes the server and web app. You can install
optional extensions from Prusa Connect's marketplace.

Install it from the app repository to get each new version as an update in
Home Assistant, or download an archive from
[GitHub Releases](https://github.com/esaueng/ha-prusa-connect/releases) to
run it as a local app.
The [Home Assistant app workflow](https://github.com/esaueng/ha-prusa-connect/actions/workflows/home-assistant-app.yml)
builds and tests `main` daily at 08:43 UTC. It publishes the current commit
after both archives pass their tests. Each commit can have one release. The
same build pushes an image for each architecture to the GitHub container
registry and moves the app repository on the `ha-app` branch to the new
version.
GitHub can disable the schedule after 60 days without repository activity.
An archive's app version is the major and minor version from `VERSION`
followed by the commit's time in UTC, such as `0.1.20261210082007` for
08:20:07 on 10 December 2026. A commit made later has a higher version, so
Home Assistant offers its archive as an update. Commits made in the same
second share a version, such as the commits of one merged pull request. Each
release's commit has its own.
To build an archive from a git checkout, run the following from the
repository root with Docker Buildx. Use `amd64` for an Intel or AMD system.

```sh
sh scripts/package-home-assistant.sh aarch64 /tmp/ha-prusa-connect
```

## Install from the app repository

1. Go to **Settings > Apps > App store**. Open **⋮ > Repositories**, add
   `https://github.com/esaueng/ha-prusa-connect#ha-app` and close the dialog.
2. Select **ha-prusa-connect** in the store and install it. Home Assistant
   pulls the image for your system.
3. Start it and complete first-run setup as in steps 4 and 5 of
   [install from an archive](#install-from-an-archive).

Home Assistant then shows **Update** on the app when a new version is
published. With **Auto update** on, it installs the update by itself.

## Move from the local app

Home Assistant treats the app from the app repository as a different app
from the local one, with its own data folder. The local app hands its data
over through the share folder:

1. Back up the local app. Update it to an archive from a release made after
   the app repository started, so that it has the **handover** option.
2. On the local app's **Configuration** tab, turn on
   **Hand over to the app repository** and save. Restart the app. Its log
   says that it handed its data over, and its server stays stopped.
3. Stop the local app. Install ha-prusa-connect from the app repository as
   above and start it. It takes the handed over data only while its data
   folder is empty, so start it for the first time after the handover.
4. Its log says that it took over the data. Sign in with your existing
   account and check your printers. Uninstall the local app.

The copy in `/share/ha-prusa-connect` holds the app's keys and database.
Other apps that map the share folder can read it until the new app takes it
and removes it, so start the new app soon after the handover. If you change
your mind, turn the option off and start the local app again. It removes
the copy.

## Install from an archive

1. Download the archive for your system. Use `aarch64` on 64-bit ARM or
   `amd64` on 64-bit Intel and AMD. Find the CPU architecture under
   **Settings > System > Repairs > ⋮ > System information**.
2. Extract the archive. Copy the entire `ha-prusa-connect` folder into
   Home Assistant's `local_apps` folder. Some versions of the Samba Share
   app show the folder as `addons`.
3. Go to **Settings > Apps > Install app**. Reload the app store from the
   menu if needed. In **Local apps**, select **ha-prusa-connect** and install it.
4. Start the app. Open its web UI using the Home Assistant box's LAN address
   on port `8080`. The app's **Log** tab shows the one-time setup code.
5. Complete first-run setup with sign-in and printer approval enabled.

## Connect a printer

In Prusa Connect, open **Add a printer** and download the USB settings file.
Check that it gives the printer the Home Assistant box's LAN address and
published port. Load it on the printer and approve the pairing code.

The app uses the Home Assistant host network so a browser on the local
network can receive live camera video. Keep port `8080` available on the
host for the web app and the default printer connection.

Use the first-run wizard's encryption step to turn on HTTPS for the web app
or TLS for the printers. For a dedicated printer listener, choose port
`8443` in the wizard and keep it available on the host before pairing.
If you enable web HTTPS, open the app's `https://` address directly.

## Pair a Buddy3D camera

The app includes the Buddy3D camera extension. Open **Settings > Extensions**
in Prusa Connect and install **Buddy3D camera**. Approve TCP port `9443` so
the camera can reach the app on the local network.

In the extension settings, use the Home Assistant host's LAN address as
the address the camera dials. Keep `9443` free on that host. In the printer's
**Cameras** tab, add a camera of type **Buddy3D camera** and follow its
pairing instructions. The camera needs firmware `3.1.7` or later and a
FAT32 microSD card for the pairing file. The browser must be able to reach
the camera on the network to play its WebRTC live view.

## Slice on the server

The app includes the Server slicing extension and a PrusaSlicer for it. Open
**Settings > Extensions**, install **Server slicing** and approve it. The
**Slicing** page then opens on a build plate, with the printer, print and
filament presets of PrusaSlicer ready to use. Update the extension there when
an installed one is older.

The PrusaSlicer is the package of the Debian release the app is built on. The
**⋯ > Slicers** page there can install another version beside it. GitHub
publishes no Linux build after 2.8.1.

## Get a warning when a print fails

The app includes the Spaghetti detection extension. It looks at the stored
camera pictures of a running print and warns when they look like a failed
print. The pictures stay on this machine.

1. Open **Settings > Extensions**, install **Spaghetti detection** and approve
   it.
2. In its settings, press **Download**. The model is about 50 MB. It is the
   work of PrintGuard's author and has a license of its own, which the page
   names.
3. In the printer's **Cameras** tab, set **Keep a picture** to
   **Every 30 sec**.
4. Open the printer's **Spaghetti** tab to see the scores. To let the
   extension pause this printer, turn on **Pause the print**. It is off until
   you do.

A warning can be wrong, and a failed print can be missed. Remove any other
extension that pauses on a failed print, so that two of them do not act on one
printer.

## Extensions the app carries

Each extension the app carries is offered from `core.modules_local` in
`config.yaml`. When the app starts, it adds the entry of each extension it
carries that the file does not name yet. An older installation then offers a
new extension too. An entry the file already names keeps its value.

## Back up and update

The app stores its configuration, database and print files in its private
`/data/prusa-connect` folder. Home Assistant includes the folder in app
backups. A host administrator can edit `config.yaml` inside the app
container and restart the app for advanced changes after setup.
Keep file and database paths within the app's data folder.

The server stays online during backups. Allow free space for an extra copy
of each SQLite database and the backup archive. Each database has its own
snapshot time. Stop the app before a backup to capture all files at one time.
Restore online backups with this version or a later one so the app installs
a database copy if the archived original is missing or fails the SQLite
integrity check. A stopped backup can contain newer records than a copy
left by an interrupted backup.

The app retries a busy database or a shared memory file size error for over
four minutes. It uses Home Assistant API access to send a persistent
notification if the server is still offline after 75 seconds or exits with an error. Check free
space and the app log before starting it again.

The default database for module settings is `/data/prusa-connect/records.db`.
On upgrade, the app adds the database to `config.yaml` when the file has no
`resources.db` block and the server's resource overlay has no record database.
When it adds the block, it rewrites the YAML. Indentation and blank lines can
change.

To turn off the default in `config.yaml`, set `resources.db.records.enabled`
to `false` and restart the app. Deleting the only database declaration brings
the default back on the next start.

Disable or remove the active database before declaring its replacement. For
an API-managed database, set `enabled` to `false` through the API or send
`DELETE /api/v1/resources/db/<name>` with the current quoted resource version
in `If-Match` before adding the YAML declaration. If more than one record
database is enabled, the server logs their names and keeps them stopped. It
still starts other resources.

Check the listener ports before updating or rebuilding from a new archive.
Make sure other services leave `8080` and any dedicated printer port free
on the host. Host networking uses the server's listener ports directly,
so the app cannot start if a port is already in use.

The web app and default printer connection listen on `8080` on the host,
even when the old mapping was blank. If you left the mapping blank to keep
the service off the local network, keep your current version until you can
restrict access to that port on the host.

If you set a custom web port under **Configuration > Network** in an earlier
version, restore it to `8080` before updating. This updates the **Open Web
UI** button. If a printer used a different mapped port, update its
connection address to the port the server listens on.

A dedicated printer listener becomes reachable on the host even when its
old port mapping was blank. To keep it private, set
`core.connectors.<name>.config.listener.addr` to `localhost:8443` in the
server configuration before updating. Use the listener's current port
if it differs from `8443`.

The app from the app repository updates from Home Assistant. The rest of
this section is for the local app.

Back up the app before replacing its files in `local_apps`. Reload the app
store, and Home Assistant offers **Update** for an archive with a higher
version than the installed one. With **Auto update** on, Home Assistant
applies it at a periodic check, which runs every 16 hours, once the copied
`config.yaml` is a day old by its modification time. A copy can keep the
archive's time or set the current one. For an archive with the installed
version, such as one built again from the same commit, use **Rebuild** from
the app's menu instead. Keep the same folder and app slug so Home Assistant
uses the existing app data.

To go back to an older archive, turn off **Auto update** first, because
Home Assistant can apply a lower version as an automatic update. Then put
the older folder back in `local_apps` and restore the app's backup from
before the update. The app's menu offers neither **Update** nor **Rebuild**
for a lower version.
