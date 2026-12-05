# Wi-Fi from the hub computer, and a Wi-Fi change that reaches paired devices

Written 2026-12-04 for D151. The product owner chose on 2026-12-04 (section 5). Section 3 is specified in [protocol.md](protocol.md) and built (2026-12-05), not yet tried on boards. Section 2 is not built yet. "‡" marks a value or a system behaviour to be measured before it is relied on.

## 1. What exists today

- The site has one Wi-Fi network: a name and a password, set with `hsn site wifi --name <name> --password <password|->` or the app's `site.wifi`. The hub keeps both in its database. `site.show` gives the name, never the password.
- A device receives them once, in its pairing data ([protocol.md](protocol.md) section 9). Sirens need them, and so does a gateway that is not on USB. Sensors get them too, for firmware updates over Wi-Fi.
- Nothing sends them again. A device paired before the Wi-Fi was set has none, and a changed password reaches no device: each must be paired again. On the bench on 2026-12-04 the sensor was paired with no Wi-Fi set, so a rollout held it as `needsPhone`.

## 2. Reading the network from the hub computer

**The name.** The hub asks the system which Wi-Fi network the computer is on.

| System | How ‡ | Rights |
| --- | --- | --- |
| Windows | `netsh wlan show interfaces`: the name, the radio band and whether the network uses a shared password | none |
| macOS | the system's Wi-Fi interface (CoreWLAN, or `networksetup -getairportnetwork`) | recent versions give the name only to a program allowed to use location |
| Linux | NetworkManager: `nmcli -t -f active,ssid dev wifi` | none |

**The password.** Every system guards saved Wi-Fi passwords, and the hub's own service account has no right to them. So the service never reads the password. A person does, once, with the system's own permission prompt:

| System | How ‡ | The prompt |
| --- | --- | --- |
| Windows | `netsh wlan show profile name="<name>" key=clear` | administrator rights (the UAC prompt) |
| macOS | the keychain item of the network (`security find-generic-password -D "AirPort network password" -a "<name>" -w`) | the keychain's password dialog |
| Linux | `nmcli -s -g 802-11-wireless-security.psk connection show "<name>"` | root, or the desktop's own prompt |

**Where it is offered.**

1. **At install.** The installer already runs with administrator rights. After the hub is set up it says: "This computer is on the Wi-Fi network 'X'. Use it for your sirens and for device updates?" On yes it reads the password and hands name and password to the hub as `site.wifi` does.
2. **Later, on the hub computer.** `hsn site wifi --from-this-computer` does the same, and asks for the rights it needs.
3. **In the app.** The Wi-Fi page shows the name the hub computer is on as a suggestion, with the password field empty. The app cannot raise a prompt on the hub computer, so the password is typed there, or the page says to run the command above on the hub computer.

**When it is not offered.** The command and the installer say why and fall back to typing:

- the computer is on a cable, or on no network;
- the network asks for a user name as well (a work network): the boards cannot join it;
- the computer is on the 5 GHz band of a network whose 2.4 GHz band has a different name. The boards use 2.4 GHz only. Where one name covers both bands, as most home routers do, it is offered, with one line saying the boards will use the 2.4 GHz band.

**What is never done.** The hub does not read the password without a person's yes, does not log it, and does not show it. A password read from the system is treated exactly as a typed one.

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
| Hub | The site's Wi-Fi version, who holds which, sending until held; `hsn site wifi --from-this-computer`; the name the computer is on in `site.show` |
| Installer | The offer at install |
| App | The suggested name on the Wi-Fi page, and each device's "has the current Wi-Fi" state |

## 5. Chosen by the product owner on 2026-12-04

1. **The offer is made at install, by the command on the hub computer, and as a suggested name in the app.** Where the hub computer is asked, it asks for administrator rights and reads the password too.
2. **When the hub computer moves to another network, the hub says so** with a notification to the people who may manage the system. Nothing changes by itself.
3. **A siren or a gateway tries new details before it gives up the old ones.**
4. **Built first: a Wi-Fi change that reaches paired devices** ([protocol.md](protocol.md) section 7, "Changing the site's Wi-Fi"). Then the command, the app's suggestion and the installer's offer.

## 6. Still open

- **Reading the password when the request comes from the phone.** The app cannot raise a permission prompt on the hub computer. Either the password is typed in the app, or the installer sets up a small helper on the hub computer, with administrator rights, that the hub may ask for the password of the network the computer is on. With the helper, "use this computer's Wi-Fi" and the new-router notification work from the phone with one tap. Asked on 2026-12-04; not yet answered.
