# Wi-Fi from the hub computer, and a Wi-Fi change that reaches paired devices

Written 2026-12-04 for D151. The product owner chose on 2026-12-04 (section 5); section 3 is now specified in [protocol.md](protocol.md). Nothing here is built yet. "‡" marks a value or a system behaviour to be measured before it is relied on.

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

A new message, **Wi-Fi details**, from the hub to any device: the name and the password, in the form the pairing data carries them (a length, then the bytes; at most 32 and 64). It is sealed under the device's key as every packet is, so it can be read by that device only.

| Device | When it is sent | Path |
| --- | --- | --- |
| Siren | at once when the site's Wi-Fi changes, and again until the siren reports the new version | Wi-Fi while its link is up, and LoRa at the same time, as a siren command goes |
| Gateway | at once | its own link, USB or Wi-Fi |
| Sensor | in answer to its next packet, in place of the reply, when it does not hold the current version | LoRa |

- **A version.** The site's Wi-Fi gets a one-byte version, sent with the details. Each device reports the version it holds: a siren and a gateway in their reports, a sensor in its Started and when it asks for an update. The hub sends the details to a device until that device reports the current version.
- **The common case is a new router.** The sirens are then off Wi-Fi already, so the LoRa path is the one that matters: the details go by radio and the siren joins the new network by itself.
- **A device keeps the old details until the new ones work.** It writes the new ones, tries them, and goes back to the old ones if it cannot join within 2 minutes ‡, so a mistyped password does not cut a siren off a network that still works.
- **Size.** With the longest name and password the packet is about 120 bytes ‡. At the slowest data rate that is several seconds on air; whether it fits the reply windows there, or must be sent in two parts, is to be measured ‡.
- **Devices paired with no Wi-Fi set** get the details the same way, the first time the site's Wi-Fi is set.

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
