# Cinnamon Control-Center

<p align="center"><img width="700" src="https://ik.imagekit.io/jayasampurna02/Github/Screenshot%202026-12-29%2012-33-06.262.png" /></p>

**Requirements:** Linux Mint with Cinnamon, `nmcli` (NetworkManager) and `rfkill`. Bluetooth Manager needs Blueman or Blueberry.

1. **Extract the ZIP file.** Open a terminal in the folder containing the download and run:
   ```bash
   unzip control-center-cinnamon.zip -d control-center
   cd control-center
   ```

2. **Run the installer.**
   ```bash
   bash install.sh
   ```
   This copies the applet to `~/.local/share/cinnamon/applets/`.

3. **Add it to the panel.** Right-click the panel, choose **Applets**, select **Control Center**, then click the **+** button.

4. **Reload Cinnamon if needed.** If the applet doesn't appear, press **Ctrl+Alt+Esc** (X11 session), or log out and log back in.

## Using it

- **Left-click** Wi-Fi or Bluetooth to turn it on or off.
- **Right-click** Wi-Fi or Bluetooth to open the network or Bluetooth Manager options.
- **Hover** over Bluetooth to see connected devices and their battery levels, if reported.
- **Right-click the panel icon** and choose **Configure...** to change the settings.

## Uninstalling

Remove the applet from the panel, then run:
```bash
rm -r ~/.local/share/cinnamon/applets/control-center@HazellFernandez
```
