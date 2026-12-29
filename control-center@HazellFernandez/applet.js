const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Util = imports.misc.util;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const { St, Gio, GLib, Cvc } = imports.gi;
const Gettext = imports.gettext;

const MPRIS = "org.mpris.MediaPlayer2";
const DEFAULT_ICON = "preferences-system-symbolic";

// Teks mengikuti bahasa sistem; sumbernya bahasa Inggris, terjemahan ada di folder po/
const UUID = "control-center@local";
Gettext.bindtextdomain(UUID, GLib.get_user_data_dir() + "/locale");
function _(text) {
    return Gettext.dgettext(UUID, text);
}

// Menghapus latar/bingkai bawaan tema Cinnamon agar transparansi benar-benar tembus
const CLEAR = "background-color: transparent; background-gradient-direction: none; " +
    "background-image: none; border-image: none; border: none; box-shadow: none;";
const FLAT = "background-gradient-direction: none; background-image: none; border-image: none; box-shadow: none;";

// Layanan screenshot bawaan Cinnamon (nama D-Bus berbeda antar versi)
const SHOOTERS = [
    {
        name: "org.cinnamon.Screenshot", path: "/org/cinnamon/Screenshot",
        full: file => new GLib.Variant("(bsb)", [false, file, false]),
        area: (a, file) => new GLib.Variant("(iiiibsb)", [...a, false, file, false])
    },
    {
        name: "org.gnome.Shell.Screenshot", path: "/org/gnome/Shell/Screenshot",
        full: file => new GLib.Variant("(bbs)", [false, true, file]),
        area: (a, file) => new GLib.Variant("(iiiibs)", [...a, true, file])
    }
];

function settingsFor(schema, key) {
    let found = Gio.SettingsSchemaSource.get_default().lookup(schema, true);
    return found && found.has_key(key) ? new Gio.Settings({ schema_id: schema }) : null;
}

function run(cmd, callback) {
    Util.spawnCommandLineAsyncIO("env LC_ALL=C " + cmd, (out, err, code) => {
        if (callback) callback(out || "", code);
    });
}

function icon(name, size) {
    return new St.Icon({ icon_name: name, icon_type: St.IconType.SYMBOLIC, icon_size: size || 16 });
}

class Tile {
    constructor(iconName, title, onClick) {
        this.button = new St.Button({ style_class: "cc-tile", reactive: true, can_focus: true, track_hover: true });
        let row = new St.BoxLayout({ style_class: "cc-tile-row" });
        this.onChange = null;
        this.circle = new St.Bin({ style_class: "cc-circle", child: icon(iconName) });
        let text = new St.BoxLayout({ vertical: true });
        this.title = new St.Label({ text: title, style_class: "cc-title" });
        this.sub = new St.Label({ text: "", style_class: "cc-sub" });
        text.add(this.title);
        text.add(this.sub);
        row.add(this.circle, { y_fill: false, y_align: St.Align.MIDDLE });
        row.add(text, { y_fill: false, y_align: St.Align.MIDDLE });
        // Isi tombol rata kiri, supaya ikon sejajar walau panjang teks berbeda
        this.button.x_align = St.Align.START;
        this.button.set_child(row);
        this.button.set_x_expand(true);
        // Klik kiri menjalankan aksi, klik kanan membuka menu (bila ada)
        this.onContext = null;
        this.available = true;
        this.button.set_button_mask(St.ButtonMask.ONE | St.ButtonMask.THREE);
        this.button.connect("clicked", (actor, mouseButton) => {
            if (mouseButton === 3) {
                if (this.onContext) this.onContext();
            } else if (this.available) onClick();
        });
        this.active = false;
    }

    set(active, sub, available = true) {
        this.active = active;
        this.sub.set_text(sub !== undefined ? sub : (active ? _("On") : _("Off")));
        if (active) this.circle.add_style_class_name("cc-on");
        else this.circle.remove_style_class_name("cc-on");
        this.available = available;
        this.button.reactive = available || !!this.onContext;
        this.button.opacity = available ? 255 : 110;
        if (this.onChange) this.onChange();
    }
}

class ControlCenter extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.set_applet_tooltip("Control Center");
        this._surfaces = [];
        this._sliders = [];
        this._contextMenus = [];

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind("panel-icon", "panelIcon", () => this._updateIcon());
        for (let [key, prop] of [["theme-mode", "themeMode"], ["background-opacity", "bgOpacity"],
            ["button-opacity", "buttonOpacity"], ["accent-color", "accent"]])
            this.settings.bind(key, prop, () => this._applyTheme());
        this.settings.bind("screenshot-mode", "shotMode");
        this.settings.bind("screenshot-folder", "shotFolder");
        this._updateIcon();

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this.notif = settingsFor("org.cinnamon.desktop.notifications", "display-notifications");
        this.night = settingsFor("org.cinnamon.settings-daemon.plugins.color", "night-light-enabled");
        this.gtk = settingsFor("org.cinnamon.desktop.interface", "gtk-theme");
        this.shell = settingsFor("org.cinnamon.theme", "name");
        this.portal = settingsFor("org.x.apps.portal", "color-scheme");

        this._build();
        this._applyTheme();
        this._initAudio();
        this.menu.connect("open-state-changed", (menu, open) => {
            if (open) this.refresh();
            else {
                this._closeContextMenus();
                this.btTooltip.hide();
                this.batteryTooltip.hide();
            }
        });
    }

    _card(vertical = true) {
        let card = new St.BoxLayout({ vertical: vertical, style_class: "cc-card" });
        this._surfaces.push({ actor: card, kind: "card" });
        this.root.add(card);
        return card;
    }

    _tileRow(a, b) {
        let row = new St.BoxLayout({ style_class: "cc-row" });
        row.add(a.button, { expand: true, x_fill: true });
        row.add(b.button, { expand: true, x_fill: true });
        this.root.add(row);
        for (let tile of [a, b]) {
            this._watch({ actor: tile.button, kind: "tile" });
            let circle = { actor: tile.circle, kind: "circle", tile: tile };
            this._surfaces.push(circle);
            tile.onChange = () => this._paint(circle);
        }
    }

    _addContextMenu(tile, entries) {
        let box = new St.BoxLayout({ vertical: true, style_class: "cc-card", visible: false });
        this._surfaces.push({ actor: box, kind: "card" });
        this.root.add(box);
        this._contextMenus.push(box);
        for (let [iconName, label, command] of entries) {
            let row = new St.BoxLayout({ style_class: "cc-tile-row" });
            row.add(icon(iconName), { y_fill: false, y_align: St.Align.MIDDLE });
            row.add(new St.Label({ text: label, style_class: "cc-title" }), { y_fill: false, y_align: St.Align.MIDDLE });
            let item = new St.Button({ style_class: "cc-menu-item", reactive: true, can_focus: true,
                track_hover: true, x_align: St.Align.START, child: row });
            item.connect("clicked", () => {
                let cmd = command();
                this.menu.close();
                if (!GLib.find_program_in_path(cmd.split(" ")[0])) Main.notify(_("Application not found"), cmd);
                else Util.spawnCommandLine(cmd);
            });
            this._watch({ actor: item, kind: "tile" });
            box.add(item);
        }
        tile.onContext = () => {
            let show = !box.visible;
            this._closeContextMenus();
            box.visible = show;
        };
    }

    _closeContextMenus() {
        this._contextMenus.forEach(box => box.hide());
    }

    _bluetoothManager() {
        // Mint baru memakai Blueman, versi lama memakai Blueberry
        return ["blueman-manager", "blueberry"].find(p => GLib.find_program_in_path(p)) || "blueman-manager";
    }

    // Daftar perangkat terhubung dari BlueZ; baterai cadangan dari UPower
    _updateDevices() {
        Gio.DBus.system.call("org.bluez", "/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects",
            null, null, Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                let devices;
                try {
                    let objects = conn.call_finish(res).recursiveUnpack()[0];
                    devices = Object.values(objects)
                        .filter(o => o["org.bluez.Device1"] && o["org.bluez.Device1"].Connected)
                        .map(o => ({
                            name: o["org.bluez.Device1"].Alias || o["org.bluez.Device1"].Address,
                            address: o["org.bluez.Device1"].Address,
                            battery: o["org.bluez.Battery1"] ? o["org.bluez.Battery1"].Percentage : null
                        }));
                } catch (e) {
                    global.log("control-center bluetooth: " + e.message);
                    this.btTooltip.set_text(_("Bluetooth service unavailable"));
                    return;
                }
                this._showDevices(devices);
                if (devices.some(d => d.battery === null) && GLib.find_program_in_path("upower")) {
                    run("upower --dump", out => {
                        let blocks = out.toUpperCase().split("\n\n");
                        for (let d of devices) {
                            if (d.battery !== null) continue;
                            let block = blocks.find(b => b.includes(d.address.toUpperCase()));
                            let match = block && !/SHOULD BE IGNORED/.test(block) && block.match(/PERCENTAGE:\s*(\d+)/);
                            if (match) d.battery = Number(match[1]);
                        }
                        this._showDevices(devices);
                    });
                }
            });
    }

    _showDevices(devices) {
        let lines = devices.map(d => d.name + "  —  " +
            (d.battery === null ? _("battery not reported") : _("battery %s").replace("%s", d.battery + "%")));
        this.btTooltip.set_text(lines.length ? _("Connected:") + "\n" + lines.join("\n") : _("No devices connected"));
    }

    _updateBattery() {
        Gio.DBus.system.call("org.freedesktop.UPower", "/org/freedesktop/UPower/devices/DisplayDevice",
            "org.freedesktop.DBus.Properties", "GetAll",
            new GLib.Variant("(s)", ["org.freedesktop.UPower.Device"]), null,
            Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                let info = null;
                try { info = conn.call_finish(res).recursiveUnpack()[0]; }
                catch (e) { global.log("control-center battery: " + e.message); }
                this._showBattery(info);
            });
    }

    _showBattery(info) {
        let name = "battery-missing";
        let text = _("No battery detected");
        if (info && info.IsPresent) {
            let level = Math.round(info.Percentage);
            // State UPower: 1 mengisi, 4 penuh, 5 menunggu pengisian
            let charging = info.State === 1;
            let base = level >= 80 ? "battery-full" : level >= 50 ? "battery-good" :
                level >= 20 ? "battery-low" : level >= 5 ? "battery-caution" : "battery-empty";
            name = info.State === 4 ? "battery-full-charged" : base + (charging ? "-charging" : "");
            let status = { 1: _("Charging"), 2: _("On battery"), 4: _("Full"), 5: _("Not charging") }[info.State];
            text = level + "%" + (status ? "  ·  " + status : "");
        }
        this.batteryIcon.icon_name = name;
        this.batteryLabel.set_text(text);
    }

    _slider(title, iconName, onChange) {
        let card = this._card();
        card.add(new St.Label({ text: title, style_class: "cc-title" }));
        let row = new St.BoxLayout();
        let ic = icon(iconName);
        let item = new PopupMenu.PopupSliderMenuItem(0);
        item.connect("value-changed", (s, value) => onChange(value));
        row.add(ic, { y_fill: false, y_align: St.Align.MIDDLE });
        row.add(item.actor, { expand: true, x_fill: true });
        card.add(row);
        this._sliders.push(item);
        return { card: card, item: item, icon: ic };
    }

    // solid = tombol selalu punya latar (baris bawah)
    _button(iconName, onClick, solid = false) {
        let b = new St.Button({ style_class: "cc-round", reactive: true, can_focus: true, track_hover: true, child: icon(iconName) });
        b.connect("clicked", () => onClick());
        this._watch({ actor: b, kind: "round", solid: solid });
        return b;
    }

    _build() {
        this.root = new St.BoxLayout({ vertical: true, style_class: "cc-root" });

        this.wifi = new Tile("network-wireless", "Wi-Fi", () => {
            run("nmcli radio wifi " + (this.wifi.active ? "off" : "on"), () => this._later());
        });
        this.bt = new Tile("bluetooth-active", "Bluetooth", () => {
            run("rfkill " + (this.bt.active ? "block" : "unblock") + " bluetooth", () => this._later());
        });
        this.dnd = new Tile("notifications-disabled", _("Do Not Disturb"), () => {
            this.notif.set_boolean("display-notifications", this.dnd.active);
            this.refresh();
        });
        this.nightTile = new Tile("weather-clear-night", _("Night Light"), () => {
            this.night.set_boolean("night-light-enabled", !this.nightTile.active);
            this.refresh();
        });
        this.dark = new Tile("weather-few-clouds-night", _("Dark Mode"), () => this._toggleDark());
        this.shot = new Tile("camera-photo", _("Screenshot"), () => this._takeScreenshot());
        this._tileRow(this.wifi, this.bt);
        this._addContextMenu(this.wifi, [
            ["network-wireless", _("Network Settings"), () => "cinnamon-settings network"],
            ["network-workgroup", _("Network Connections (advanced)"), () => "nm-connection-editor"]
        ]);
        this._addContextMenu(this.bt, [
            ["bluetooth-active", _("Bluetooth Manager"), () => this._bluetoothManager()]
        ]);
        this.btTooltip = new Tooltips.Tooltip(this.bt.button, _("Checking devices..."));
        this.bt.button.connect("notify::hover", () => {
            if (this.bt.button.hover) this._updateDevices();
        });
        this._tileRow(this.dnd, this.nightTile);
        this._tileRow(this.dark, this.shot);

        this.brightness = this._slider(_("Brightness"), "display-brightness", v => {
            this._power("SetPercentage", new GLib.Variant("(u)", [Math.max(1, Math.round(v * 100))]));
        });
        this.volume = this._slider(_("Volume"), "audio-volume-high", v => this._setVolume(v));

        let media = this._card(false);
        let text = new St.BoxLayout({ vertical: true });
        this.track = new St.Label({ text: _("No media"), style_class: "cc-title cc-track" });
        this.artist = new St.Label({ text: "", style_class: "cc-sub cc-track" });
        text.add(this.track);
        text.add(this.artist);
        media.add(text, { expand: true });
        media.add(this._button("media-skip-backward", () => this._media("Previous")), { y_fill: false });
        media.add(this._button("media-playback-start", () => this._media("PlayPause")), { y_fill: false });
        media.add(this._button("media-skip-forward", () => this._media("Next")), { y_fill: false });

        let bottom = new St.BoxLayout({ style_class: "cc-row cc-bottom" });
        let actions = [
            ["preferences-system", "cinnamon-settings"],
            ["system-lock-screen", "cinnamon-screensaver-command -l"],
            ["system-log-out", "cinnamon-session-quit --logout"],
            ["system-shutdown", "cinnamon-session-quit --power-off"]
        ];
        let open = cmd => {
            this.menu.close();
            Util.spawnCommandLine(cmd);
        };
        actions.forEach(([name, cmd], i) => {
            // Ruang kosong di antara tombol: Settings rata kiri, Power rata kanan
            if (i > 0) bottom.add(new St.Widget(), { expand: true });
            bottom.add(this._button(name, () => open(cmd), true), { x_fill: false, y_fill: false });
        });
        this.root.add(bottom);

        // Status baterai di bawah Settings: ikon polos, teks di sampingnya
        let batteryRow = new St.BoxLayout({ style_class: "cc-tile-row" });
        this.batteryIcon = icon("battery-missing");
        this.batteryLabel = new St.Label({ text: "", style_class: "cc-sub" });
        // Lebar kotak ikon sama dengan tombol Settings, agar ikonnya segaris
        batteryRow.add(new St.Bin({ style_class: "cc-battery-icon", child: this.batteryIcon }), { y_fill: false });
        batteryRow.add(this.batteryLabel, { y_fill: false, y_align: St.Align.MIDDLE });
        this.battery = new St.Button({ reactive: true, can_focus: true, track_hover: true, child: batteryRow });
        this.battery.connect("clicked", () => open("cinnamon-settings power"));
        this.batteryTooltip = new Tooltips.Tooltip(this.battery, _("Power Management"));
        let batteryLine = new St.BoxLayout({ style_class: "cc-battery" });
        batteryLine.add(this.battery, { x_fill: false });
        this.root.add(batteryLine);
        this.menu.addActor(this.root);
    }

    _updateIcon() {
        let value = (this.panelIcon || "").trim() || DEFAULT_ICON;
        if (value.startsWith("file://")) value = Gio.File.new_for_uri(value).get_path();
        if (GLib.path_is_absolute(value)) {
            if (!GLib.file_test(value, GLib.FileTest.EXISTS)) this.set_applet_icon_symbolic_name(DEFAULT_ICON);
            else if (value.endsWith("-symbolic.svg")) this.set_applet_icon_symbolic_path(value);
            else this.set_applet_icon_path(value);
        } else if (value.endsWith("-symbolic")) {
            this.set_applet_icon_symbolic_name(value);
        } else {
            this.set_applet_icon_name(value);
        }
    }

    _watch(surface) {
        this._surfaces.push(surface);
        surface.actor.connect("notify::hover", () => this._paint(surface));
    }

    _palette() {
        let mode = this.themeMode || "glass-dark";
        let glass = mode.startsWith("glass");
        let light = mode.endsWith("light");
        let bg = glass ? this.bgOpacity / 100 : 0.97;
        let button = glass ? this.buttonOpacity / 100 : (light ? 0.9 : 0.09);
        // Pada kaca terang, tombol butuh lapisan putih lebih tebal agar terlihat
        if (glass && light) button = Math.min(1, button + 0.3);
        return {
            light: light,
            panel: light ? `rgba(232,234,240,${bg})` : `rgba(22,24,32,${bg})`,
            fill: alpha => `rgba(255,255,255,${Math.min(1, alpha).toFixed(2)})`,
            button: button,
            edge: glass ? `rgba(255,255,255,${light ? 0.6 : 0.22})` : "transparent",
            off: light ? "rgba(0,0,0,0.12)" : "rgba(255,255,255,0.18)",
            track: light ? "rgba(0,0,0,0.18)" : "rgba(255,255,255,0.25)"
        };
    }

    _paint(surface) {
        let p = this._palette();
        let actor = surface.actor;
        if (surface.kind === "circle") {
            actor.set_style(FLAT + ` background-color: ${surface.tile.active ? this.accent : p.off};` +
                (surface.tile.active ? " color: #ffffff;" : ""));
            return;
        }
        let alpha = p.button;
        if (actor.hover && surface.kind !== "card") alpha = p.light ? alpha + 0.2 : alpha + 0.1;
        // Tombol media tetap polos sampai disorot; tombol bawah selalu punya latar
        if (surface.kind === "round" && !surface.solid && !actor.hover) {
            actor.set_style(CLEAR);
            return;
        }
        actor.set_style(FLAT + ` background-color: ${p.fill(alpha)}; border: 1px solid ${p.edge};`);
    }

    _paintAll() {
        this._surfaces.forEach(s => this._paint(s));
    }

    _applyTheme() {
        if (!this.root) return;
        let p = this._palette();
        this.menu.actor.set_style(CLEAR);
        this.menu.box.set_style(CLEAR);
        this.root.set_style(FLAT + ` background-color: ${p.panel}; border: 1px solid ${p.edge};`);
        if (p.light) this.root.add_style_class_name("cc-light");
        else this.root.remove_style_class_name("cc-light");
        for (let item of this._sliders) {
            item.actor.set_style(CLEAR);
            if (item._slider) item._slider.set_style(`-slider-background-color: ${p.track}; ` +
                `-slider-active-background-color: ${this.accent}; -slider-border-color: transparent; ` +
                `-slider-active-border-color: transparent;`);
        }
        this._paintAll();
    }

    _takeScreenshot() {
        this.menu.close(false);
        if (this._shotTimer) GLib.source_remove(this._shotTimer);
        // Tunggu menu tertutup dan melepas fokus, jika tidak pemilihan area gagal
        this._shotTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
            this._shotTimer = 0;
            this._capture(0);
            return GLib.SOURCE_REMOVE;
        });
    }

    _shotPath() {
        let dir = this.shotFolder || "";
        if (dir.startsWith("file://")) dir = Gio.File.new_for_uri(dir).get_path();
        if (!dir || dir === "~") {
            let pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
            dir = pictures + "/Screenshots";
        }
        GLib.mkdir_with_parents(dir, 0o755);
        return dir + "/Screenshot_" + GLib.DateTime.new_now_local().format("%Y-%m-%d_%H-%M-%S") + ".png";
    }

    _capture(index) {
        let shooter = SHOOTERS[index];
        if (!shooter) return this._captureFallback();
        let call = (method, params, timeout, callback) => {
            Gio.DBus.session.call(shooter.name, shooter.path, shooter.name, method, params, null,
                Gio.DBusCallFlags.NONE, timeout, null, (conn, res) => {
                    let out;
                    try {
                        out = conn.call_finish(res).deepUnpack();
                    } catch (e) {
                        // Dibatalkan pengguna dengan Esc / klik tanpa menyeret
                        if (/cancel/i.test(e.message)) return;
                        global.log("control-center screenshot: " + e.message);
                        this._capture(index + 1);
                        return;
                    }
                    callback(out);
                });
        };
        let file = this._shotPath();
        let done = out => {
            if (out[0]) Main.notify(_("Screenshot saved"), file);
            else Main.notify(_("Screenshot failed"), _("Check the destination folder permissions."));
        };
        if (this.shotMode === "full") call("Screenshot", shooter.full(file), 10000, done);
        else call("SelectArea", null, 300000, area => {
            file = this._shotPath();
            call("ScreenshotArea", shooter.area(area, file), 10000, done);
        });
    }

    // Cadangan bila layanan bawaan Cinnamon tidak tersedia
    _captureFallback() {
        if (!GLib.find_program_in_path("gnome-screenshot")) {
            Main.notify(_("Screenshot failed"), _("Install it with:") + " sudo apt install gnome-screenshot");
            return;
        }
        let file = this._shotPath();
        let args = ["gnome-screenshot", "-f", file];
        if (this.shotMode !== "full") args.splice(1, 0, "-a");
        Util.spawn(args);
    }

    _later() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            this._timer = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    refresh() {
        run("nmcli radio wifi", (out, code) => {
            let on = out.trim() === "enabled";
            this.wifi.set(on, on ? _("On") : _("Off"), code === 0);
            if (!on) return;
            run("nmcli -t -f TYPE,NAME connection show --active", list => {
                let line = list.split("\n").find(l => l.startsWith("802-11-wireless:"));
                this.wifi.set(true, line ? line.slice(16).replace(/\\:/g, ":") : _("Not connected"));
            });
        });
        run("rfkill list bluetooth", out => {
            let present = out.trim().length > 0;
            let on = present && !/blocked: yes/.test(out);
            this.bt.set(on, present ? undefined : _("Unavailable"), present);
        });
        let dnd = this.notif && !this.notif.get_boolean("display-notifications");
        this.dnd.set(!!dnd, undefined, !!this.notif);
        this.nightTile.set(!!this.night && this.night.get_boolean("night-light-enabled"),
            this.night ? undefined : _("Unavailable"), !!this.night);
        this.dark.set(!!this.gtk && /-Dark/.test(this.gtk.get_string("gtk-theme")), undefined, !!this.gtk);
        this.shot.set(false, this.shotMode === "full" ? _("Full screen") : _("Select area"));
        this._paintAll();

        this._power("GetPercentage", null, result => {
            this.brightness.card.visible = result !== null;
            if (result) this.brightness.item.setValue(result[0] / 100);
        });
        this._updateVolume();
        this._updateMedia();
        this._updateDevices();
        this._updateBattery();
    }

    _toggleDark() {
        let toDark = !this.dark.active;
        // Penamaan tema Mint: Mint-Y-Aqua <-> Mint-Y-Dark-Aqua
        let convert = name => {
            let base = name.replace("-Dark", "");
            if (!toDark) return base;
            let m = base.match(/^(Mint-[XYL])(.*)$/);
            return m ? m[1] + "-Dark" + m[2] : base + "-Dark";
        };
        let exists = (name, sub) => [GLib.get_home_dir() + "/.themes", GLib.get_user_data_dir() + "/themes", "/usr/share/themes"]
            .some(dir => GLib.file_test(dir + "/" + name + "/" + sub, GLib.FileTest.IS_DIR));
        let apply = (settings, key, sub) => {
            if (!settings) return;
            let next = convert(settings.get_string(key));
            if (exists(next, sub)) settings.set_string(key, next);
        };
        apply(this.gtk, "gtk-theme", "gtk-3.0");
        apply(this.shell, "name", "cinnamon");
        if (this.portal) this.portal.set_string("color-scheme", toDark ? "prefer-dark" : "default");
        this.refresh();
    }

    _power(method, params, callback) {
        Gio.DBus.session.call("org.cinnamon.SettingsDaemon.Power", "/org/cinnamon/SettingsDaemon/Power",
            "org.cinnamon.SettingsDaemon.Power.Screen", method, params, null,
            Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                let value = null;
                try { value = conn.call_finish(res).deepUnpack(); } catch (e) { /* tanpa backlight */ }
                if (callback) callback(value);
            });
    }

    _initAudio() {
        this.mixer = new Cvc.MixerControl({ name: "Control Center" });
        this._mixerIds = [
            this.mixer.connect("state-changed", () => this._updateVolume()),
            this.mixer.connect("default-sink-changed", () => this._updateVolume())
        ];
        this.mixer.open();
    }

    _sink() {
        return this.mixer.get_state() === Cvc.MixerControlState.READY ? this.mixer.get_default_sink() : null;
    }

    _updateVolume() {
        let sink = this._sink();
        if (!sink) return;
        let v = sink.is_muted ? 0 : sink.volume / this.mixer.get_vol_max_norm();
        this.volume.item.setValue(Math.min(1, v));
    }

    _setVolume(value) {
        let sink = this._sink();
        if (!sink) return;
        sink.volume = Math.round(value * this.mixer.get_vol_max_norm());
        sink.push_volume();
        if (sink.is_muted !== (value === 0)) sink.change_is_muted(value === 0);
    }

    _bus(name, path, iface, method, params, callback) {
        Gio.DBus.session.call(name, path, iface, method, params, null,
            Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                try {
                    let out = conn.call_finish(res);
                    if (callback) callback(out);
                } catch (e) { global.log("control-center: " + e.message); }
            });
    }

    _updateMedia() {
        this._bus("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", null, out => {
            this.player = out.deepUnpack()[0].find(n => n.startsWith(MPRIS + "."));
            if (!this.player) {
                this.track.set_text(_("No media"));
                this.artist.set_text("");
                return;
            }
            this._bus(this.player, "/org/mpris/MediaPlayer2", "org.freedesktop.DBus.Properties", "Get",
                new GLib.Variant("(ss)", [MPRIS + ".Player", "Metadata"]), res => {
                    let data = res.recursiveUnpack()[0];
                    this.track.set_text(String(data["xesam:title"] || _("Playing media")));
                    this.artist.set_text([].concat(data["xesam:artist"] || []).join(", "));
                });
        });
    }

    _media(method) {
        if (!this.player) return;
        this._bus(this.player, "/org/mpris/MediaPlayer2", MPRIS + ".Player", method, null, () => this._later());
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        if (this._timer) GLib.source_remove(this._timer);
        if (this._shotTimer) GLib.source_remove(this._shotTimer);
        this.settings.finalize();
        this._mixerIds.forEach(id => this.mixer.disconnect(id));
        this.mixer.close();
        this.btTooltip.destroy();
        this.batteryTooltip.destroy();
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new ControlCenter(metadata, orientation, panelHeight, instanceId);
}
