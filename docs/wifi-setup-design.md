# Wi-Fi from the hub computer, and a Wi-Fi change that reaches paired devices

Written 2026-12-04 for D151. The product owner chose on 2026-12-04 (section 5). The product owner chose again on 2026-12-07 (section 6, D152). Section 3 is specified in [protocol.md](protocol.md), built (2026-12-05) and tried on two boards on 2026-12-07: a gateway on USB and a sensor over LoRa ([M1b-bench-first-run.md](spikes/M1b-bench-first-run.md)); no siren has been tried. Of section 2, the command, the line in `hsn site show` and the moved-network notification are built (2026-12-05); the installer's offer and the app's suggestion are not. The saved password has not been read for real on any system yet. "‡" marks a value or a system behaviour to be measured before it is relied on.

## 1. What exists today

As it was on 2026-12-04, before this was built:

- The site has one Wi-Fi network: a name and a password, set with `hsn site wifi --name <name> --password <password|->` or the app's `site.wifi`. The hub keeps both in its database. `site.show` gives the name, never the password.
- A device receives them once, in its pairing data ([protocol.md](protocol.md) section 9). Sirens need them, and so does a gateway that is not on USB. Sensors get them too, for firmware updates over Wi-Fi.
- Nothing sent them again. A device paired before the Wi-Fi was set had none, and a changed password reached no device: each had to be paired again. On the bench on 2026-12-04 the sensor was paired with no Wi-Fi set, so a rollout held it as `needsPhone`. Section 3 changes this.

## 2. Reading the network from the hub computer

**The name.** The hub asks the system which Wi-Fi network the computer is on.

| System | How ‡ | Rights |
| --- | --- | --- |
| Windows | `netsh wlan show interfaces`: the name, the radio band and whether the network uses a shared password | recent Windows 11 gives the name only while Location services are on ‡; whether the hub's service account is given it is not measured |
| macOS | none found. Measured on macOS 27 (2026-12-05): `ipconfig getsummary` hides the name, `networksetup` says it is not on a network, `system_profiler` did not answer in 5 seconds, `wdutil` needs `sudo` | so on a Mac the result is "not known", and the command falls back to typing |
| Linux | NetworkManager: `nmcli -t -f active,ssid,chan,security dev wifi` | none ‡ |

Windows and Linux are parsed from sample outputs only (English and German for Windows); neither has been run on a real machine yet. The hub reads the name at start and every 60 seconds. `hsn site show` shows it to the person at the computer; it goes into no log and no event.

**The password.** Every system guards saved Wi-Fi passwords, and the hub's own service account has no right to them. So the hub's service never reads the password itself. On Windows a helper set up by the installer reads it for the hub when a person asks ("The helper on Windows", below). Everywhere else, and on Windows when the helper is missing, a person at the hub computer reads it once, with the system's own permission prompt:

| System | How ‡ | The prompt |
| --- | --- | --- |
| Windows | `netsh wlan show profile name="<name>" key=clear` | administrator rights (the UAC prompt). The command starts an elevated copy of itself, which checks the network is still the one confirmed, reads the password and gives it to the hub itself: the password passes through no file and no command line |
| macOS | the keychain item of the network (`security find-generic-password -D "AirPort network password" -a "<name>" -w`) | the keychain's password dialog |
| Linux | `nmcli -s -g 802-11-wireless-security.psk connection show "<name>"` | root, or the desktop's own prompt |

**Where it is offered.**

1. **At install.** The installer already runs with administrator rights. After the hub is set up it says: "This computer is on the Wi-Fi network 'X'. Use it for your sirens and for device updates?" On yes it reads the password and hands name and password to the hub as `site.wifi` does.
2. **Later, on the hub computer.** `hsn site wifi --from-this-computer` does the same. On Windows it uses the helper, with no second prompt, when the helper is there; otherwise it asks for the rights it needs.
3. **In the app.** When the hub computer is on another Wi-Fi network than the site's, the Wi-Fi page says "The hub computer is on X." Where the helper can read the password, one button, "Use this network", sets the site's Wi-Fi to it. Where it cannot, "Use this name" fills in the name and the password is typed. The suggestion is not shown when the two networks are the same.

**The helper on Windows (D152).** A request from the phone cannot raise a permission prompt on the hub computer. So the installer, which already runs with administrator rights, registers a second service, `HSNHubWifi`:

- It is the hub's own program started with `--host-wifi-helper`. It starts only when asked, runs as the system account, answers one request and exits.
- It takes no input but "probe" or "read". It works out the network the computer is on by itself, so it cannot be asked for any other network's password. For "read" it looks at the network, reads the saved password, looks at the network again, and answers only if both looks agree.
- It answers on a local socket in its own folder, `%ProgramData%\HSN Hub Wi-Fi\`. The hub's service account may start the service and connect to the socket, and nothing more.
- The hub probes it at start; the answer is the `canReadPassword` the app sees. The hub asks it to read only for a request a person made: `site.wifiFromHubComputer` from the app, with the name the person saw, or the command. If the computer has moved to another network since, the request is refused as `networkChanged`. The other refusals are `wifiHelperUnavailable`, `noSavedPassword` and `wifiReadFailed`.
- What it read is handed on exactly as a typed `site.wifi` is: the same version count, the same sending to devices, the same records, and the name and password in no log.

On a hosted Windows machine with no Wi-Fi the installed helper answered "not on Wi-Fi" in 0.93 to 0.98 s, and the installer's checks covered its service settings, its access lists, that it exits after answering, upgrade, uninstall, and removal with data. Reading a real saved password is not measured: it waits for a trial on a Windows PC on Wi-Fi ‡.

**When it is not offered.** The command and the installer say why and fall back to typing:

- the computer is on a cable, or on no network;
- the network asks for a user name as well (a work network): the boards cannot join it;
- the computer is on the 5 GHz band of a network whose 2.4 GHz band has a different name. The boards use 2.4 GHz only. Where one name covers both bands, as most home routers do, it is offered, with one line saying the boards will use the 2.4 GHz band.

**What is never done.** The hub does not read the password without a person's request, does not log it, and does not show it. It never sets the site's Wi-Fi by itself (D152). A password read from the system is treated exactly as a typed one.

## 3. A Wi-Fi change reaches paired devices

Built on 2026-12-05, firmware and hub. The rules are in [protocol.md](protocol.md): the message "Wi-Fi details (0x86)" and section 7, "Changing the site's Wi-Fi". In short:

| Device | When it is sent | Path |
| --- | --- | --- |
| Siren | at once when the site's Wi-Fi changes, and again on the pace of siren settings until its report shows the new version as held, or as one it could not join | Wi-Fi while its link is up, and LoRa at the same time, as a siren command goes. A siren command that is not yet confirmed goes first |
| Gateway | after the welcome when its hello shows another version, and at once at a change | its own link, USB or Wi-Fi |
| Sensor | only in answer to an update query that shows another version, in place of the update offer. A sensor uses Wi-Fi for updates only, so nothing is sent to one that has no update waiting | LoRa |

- **A version.** The site's Wi-Fi has a one-byte version, counted up at each change of the name or the password. Each device reports the version it holds. Setting the same name and password again changes nothing and sends nothing.
- **The common case is a new router.** The sirens are then off Wi-Fi already, so the LoRa path is the one that matters: the details go by radio and the siren joins the new network by itself.
- **A siren, or a gateway connected by Wi-Fi, keeps the old details until the new ones work.** It tries the new ones for 2 minutes ‡ and goes back if it cannot join, so a mistyped password does not cut it off a network that still works. It then reports that version as one it could not join; the hub stops sending it and notifies the people who may manage the system, once per device and version: "Could not join the new Wi-Fi: <device> could not join the Wi-Fi network with the new details and is still using the old ones. Check the name and the password.".
- **A sensor, and a gateway on USB, store the details at once.** They have no working Wi-Fi link to lose.
- **Size.** The longest packet is 117 bytes: 0.2 seconds on air at the fastest data rate, 4.6 seconds at the slowest. It is sent whole.
- **Devices paired with no Wi-Fi set** report version 0 and get the details the same way.
- **Older firmware** reports no version and is sent nothing.
- **The password is never recorded.** The hub's record of the packet it sent keeps the version only.

## 4. What changes, by part

| Part | Change |
| --- | --- |
| [protocol.md](protocol.md) | The Wi-Fi details message and its exchange; the Wi-Fi version in the pairing data, in the siren and gateway reports, and in a sensor's Started and update query |
| Firmware core (frozen) | Opening the message, keeping old and new details, reporting the version |
| Hub | The site's Wi-Fi version, who holds which, sending until held; `hsn site wifi --from-this-computer`; the name the computer is on in `site.show`; for the app, `site.wifiStatus` (the computer's network, and each siren's and gateway's state: current, waiting, could not join, not known) and `site.wifiFromHubComputer` (app channel version 2). The states are held in memory: after a hub restart a device is "not known" until it is heard, except a stored failure, which shows at once |
| Installer | The helper service on Windows and its folder, removed again at uninstall. The offer at install is held until the trial on a Windows PC |
| App | The suggestion on the Wi-Fi page; under it "Devices and this Wi-Fi", closed by default, with each device's state; one line on the device's own page |

## 5. Chosen by the product owner on 2026-12-04

1. **The offer is made at install, by the command on the hub computer, and as a suggested name in the app.** Where the hub computer is asked, it asks for administrator rights and reads the password too.
2. **When the hub computer moves to another network, the hub says so** with a notification to the people who may manage the system. Nothing changes by itself.
3. **A siren or a gateway tries new details before it gives up the old ones.**
4. **Built first: a Wi-Fi change that reaches paired devices** ([protocol.md](protocol.md) section 7, "Changing the site's Wi-Fi"). Then the command, the app's suggestion and the installer's offer.

## 6. Chosen by the product owner on 2026-12-07 (D152)

The open point was how the hub gets the password when the request comes from the phone: the app cannot raise a permission prompt on the hub computer.

1. **A helper on Windows.** The installer sets up a small helper with administrator rights. The hub asks it for the saved password of the network the computer is on. Built (section 2, "The helper on Windows"); the real read waits for a trial on a Windows PC with Wi-Fi ‡.
2. **A person asks every time.** The hub never changes the site's Wi-Fi by itself. When its computer moves to another network it notifies, as chosen on 2026-12-04, and the app then offers that network with one tap. Rejected: switching automatically when the old network is out of range.
3. **Out of the way in the app.** Nothing about Wi-Fi on the home screen. The suggestion appears on the Wi-Fi page only when the computer's network differs from the site's. Each siren's and gateway's state (has the details, waiting, could not join, not known) is low on that page and on the device's own page. Only a failure is brought to the person: by the notification of section 3, which opens the Wi-Fi section when tapped, and as a problem of the device ("Could not join the Wi-Fi" in place of "No problems") on its page and in the device list.
4. **macOS and Linux have no helper.** There the password is typed, or read by the command with the system's own prompt where the system allows it.
