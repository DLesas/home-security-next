# M1b: first run on the bench, with the parts bought

Written 2026-11-27, before the parts arrived. It does two things:

1. It adapts the bench checklist in [M1b-platform-layer.md](M1b-platform-layer.md) to the parts that were ordered, which are fewer than [dev-board-choice.md](dev-board-choice.md) lists.
2. It records a check of the radio driver against Semtech's SX1261/2 datasheet, which that report asks for before the first run (its ‡ 1).

One board with nothing wired was flashed and added to the hub on 2026-12-01, its radio was wired on 2026-12-02, a second board ran as the sensor over the radio on 2026-12-04, and the decisions of that day were tried on both boards on 2026-12-07: see the dated sections under "Steps". The siren's wiring and the door contact have not been tried. "‡ n" means row n of the ‡ table in M1b-platform-layer.md.

## Short answer

- **The radio's command codes are right.** All 31 codes the driver uses, the order and size of their arguments, and every constant marked "from memory" match datasheet Rev 2.2. Nothing has to change before the first run.
- **The datasheet raises three points the driver does not cover.** One is a small fault worth fixing (a missed interrupt can leave the gateway deaf until its next transmit). Two are timing and power facts to measure on the bench. See "Datasheet check".
- **Gateway and sensor work over the radio (2026-12-04).** Door reports, the countdown, the alarm decision, disarming, tamper, a site move and the sensor's own alarm with the hub or gateway lost all passed on two boards, with the door driven by a bench option in place of a contact. Four faults and four points for a decision came out of it; the section says what was fixed and decided the same day.
- **The decisions of 2026-12-04 hold on the boards (2026-12-07).** The missed-opening notification, the removal message, heartbeats 5 minutes apart when short of airtime, the 630 s silence floor and the fix for the gateway's return all passed, and Wi-Fi details reached the gateway on USB and the sensor over the radio. One fault came out of it and is fixed: a sensor that lost power looked as if it had missed door changes.
- **Door to siren can be tested with the parts bought.** Pairing from a phone cannot: the pairing code is shown on the e-paper display, which was not ordered. Boards are added over USB with `hsn usb add`.

## The parts on the bench

| Part | Quantity | Used for |
| --- | --- | --- |
| Olimex ESP32-S3-DevKit-Lipo, onboard antenna | 3 | Gateway, siren, sensor. No spare |
| Seeed Wio-SX1262 for XIAO, pin-header version (113010003) | 3 | The radio on each |
| RF Solutions ANT-8WPIG-UFL, 868 MHz, U.FL | 3 | One per radio |
| Jumper wires, all three kinds | 1 pack | All wiring |
| Half-size breadboard | 2 | Sensor; one spare |
| Resistor 1 MΩ, 0.25 W | 5 | Door input; cover input if tamper is tested |
| LED Kingbright L-53ID-5V (resistor built in) | 5 | Stands in for the siren |
| Reed door contact, closed while the magnet is near | 5 | The door |
| Piezo PS1240 | 1 | The sensor's countdown beeper |

Not bought, and what that changes:

| Left out | Effect on the checklist |
| --- | --- |
| MOSFET module | The LED goes straight on the siren output. No 10 kΩ pull-down is needed: the firmware turns on the pin's own pull-down |
| E-paper display | No pairing code, so no Bluetooth pairing from the phone. An unpaired board may log `panel refresh failed` after up to 12 s; that is expected. Skip the "F1 bench checklist" |
| LiPo cell | The sensor runs from USB. On USB it stays awake and never deep-sleeps, by design. Skip step 6 |
| Power profiler | Skip step 6 and spike S8 |
| 32 kHz crystal | Skip step 6.5 |
| Lever switch | A jumper wire stands in for a closed cover |
| Spare board | A board damaged in wiring stops the test |

The real siren will later be driven by the relay module from the old system, in place of the LED: its signal pin on GPIO1 with a 10 kΩ resistor from GPIO1 to ground. Its trigger level (it must switch on a high level) and coil voltage are not yet confirmed.

## Wiring

The Olimex board is too wide for a breadboard. Push jumper wires straight onto its header pins. Pins are named below by GPIO number, as printed on the board; the header positions for the radio are from [dev-board-choice.md](dev-board-choice.md) "Radio board to development board".

Before the first wire: find pin 1 of the radio board's J1 with a continuity test from its button, as that report says. Whether the radio board's headers are pins or sockets is not known until it arrives.

### Every board: the radio, 11 wires

| Radio board pin | Signal | Olimex pin |
| --- | --- | --- |
| J2-3 | 3.3 V | EXT1-1 (+3.3V) |
| J2-2 | Ground | EXT1-22 (GND) |
| J2-6 | SCK | GPIO12 (EXT1-18) |
| J2-4 | MOSI | GPIO11 (EXT1-17) |
| J2-5 | MISO | GPIO13 (EXT1-19) |
| J1-5 | NSS | GPIO10 (EXT1-16) |
| J1-3 | Reset | GPIO14 (EXT1-20) |
| J1-4 | BUSY | GPIO18 (EXT1-11) |
| J1-2 | DIO1 | GPIO21 (EXT2-18) |
| J1-6 | RF_SW | GPIO42 (EXT2-6) |
| J1-1 | Button (D0) | GPIO4 (EXT1-4) |

The button wire is not optional. The firmware reads GPIO4 on every role with no pull-up of its own; the pull-up is on the radio board. Left unconnected, the pin floats and the board sees random button presses.

Keep these wires at 20 cm or less. Plug the antenna into the radio board before any power.

### Gateway

The radio only.

### Siren

| Part | Connection |
| --- | --- |
| LED | Long leg to GPIO1, short leg to ground. No resistor |
| Cover | A jumper wire from GPIO7 to ground |

No breadboard is needed. The siren role reads the cover input, so GPIO7 must not be left open.

### Sensor

On the breadboard, with wires back to the Olimex pins:

| Part | Connection |
| --- | --- |
| Door contact | One lead to GPIO2, the other to ground |
| Door pull-up | 1 MΩ from GPIO2 to 3.3 V |
| Cover | A jumper wire from GPIO7 to ground |
| Piezo | One pin to GPIO17, the other to ground. Either way round |

The 1 MΩ on the door input is required: the firmware leaves the chip's own pull-ups off ([inputs.cpp](../../firmware/platform/esp-idf/components/hsn_esp/src/inputs.cpp)). To test a tamper alert, add a second 1 MΩ from GPIO7 to 3.3 V and pull the cover jumper out; without that resistor a pulled jumper leaves the pin floating.

Each board has only a few 3.3 V and ground pins. Run one wire of each to a breadboard row and share it from there. The second 3.3 V pin and the extra ground pins are assumed from the Espressif DevKitC-1 pinout, which the Olimex board copies; check the printed labels.

## Steps

Work on the Mac first: ESP-IDF v6.1.1 is installed there, and the port names in the original checklist are macOS names. Move the gateway to the Windows PC only after step 5 passes. The hub with a real board on a Windows USB port has never been tried (O18).

Bring up one board fully before wiring the next. With no spare, a wiring mistake found on the first board is not repeated on the other two.

| Step | Do | Changes from M1b-platform-layer.md |
| --- | --- | --- |
| 1. First flash | Its step 1, for each board | None |
| 2. First boot | Its step 2. The log must say `radio ready` | The step's "plug and unplug USB power" check needs both USB sockets in use. If `radio did not configure` appears, try the two settings its step 2.3 names (‡ 2, 3) |
| 3. Roles | Its step 3 | The sensor stays on USB power; there is no cell. The hub needs a 2.4 GHz Wi-Fi network for the siren |
| 4. First packet | Its step 4 | None. Use the bench build on the gateway to see each radio event |
| 5. Door to siren | Its step 5 | The siren's output is seen on the LED. Opening the door is taking the magnet away |
| 6. Sleep current | Skip | No cell and no profiler |
| 7. Rollback | Its step 7.1 to 7.5 and 7.7 | Skip 7.6, which needs the profiler |

Step 5 is M1b's "done when": the armed door starts the sensor's beeper, the siren's LED lights when the countdown ends, and `hsn disarm` inside the countdown stops both.

What to write down as it goes: every ‡ the steps settle, the numbers the boot log prints (‡ 23), and the signal strength at one metre in step 4.

### Tried on the Mac before the boards came (2026-11-29)

Everything in steps 1 and 3 that needs no board was run from `main`, the builds last at `a80661b`:

- **Both images build.** The default image is 1,272,112 bytes (`firmware/platform/esp-idf/build/hsn_firmware.bin`) and the bench image, which prints every radio event, is 1,306,400 bytes (`build/bench/hsn_firmware.bin`). One image serves all three roles; the role is set by `hsn usb add`. Build output is not committed, so build again after any firmware change.
- **An old `sdkconfig` breaks the build.** The first try failed with `host/ble_att.h: No such file or directory`. The generated `sdkconfig` in `firmware/platform/esp-idf/` was older than the Bluetooth work, and ESP-IDF does not apply new defaults over an existing one. Delete `sdkconfig` (and `build/bench/sdkconfig` for the bench build) and build again. Do the same whenever `sdkconfig.defaults` changes.
- **The hub and `hsn` start.** `bun hub/src/shell/main.ts --data <folder>` on an empty folder, then `hsn usb list` answered `no USB boards`, and `hsn status` and `hsn firmware list` answered. Keep the data folder's path short: the control socket's path must stay under 104 bytes.

Not tried, because it needs a board: flashing, the boot log, and everything after.

### First board on the Mac, nothing wired (2026-12-01)

One Olimex board, one cable in USB-OTG1, no radio and no other part connected. The hub ran on the Mac with its data in `/Users/dimitri/hsn-bench`.

**What worked**

- **Flashing (step 1).** The port is `/dev/cu.usbmodem101`. `erase-flash` then `flash` wrote the bootloader, the partition table and the image, each "Hash of data verified"; the blank `otadata` was skipped as already in flash after the erase. The BOOT button was not needed. The chip is an ESP32-S3 revision v0.2 with 8 MB of flash and 8 MB of PSRAM.
- **The hub finds the board (‡ 17).** `hsn usb list` shows the port, so the vendor number is Espressif's on macOS.
- **Adding it as a gateway (step 3.4).** `hsn usb add /dev/cu.usbmodem101 --name gateway1 --role gateway` answered `added gateway1` in half a second. The hub's log shows Set role, the Identity as a gateway, Provision, `provision_accepted`, then Hello, Welcome, the settings, `gateway_session_proven` and Started, all within 1.1 s. A Gateway status follows every 30 s.

**A fault found and fixed: boot text on the hub's port (‡ 16)**

At every reset the chip prints about 2.9 KB of text on the USB-OTG1 port: the ROM's lines, the bootloader's log and the app's early start-up log, up to `sleep_gpio`. It has no zero byte in it. The console setting does not stop it: on this chip the ROM's console writes to the USB port as well (`ESP_ROM_CONSOLE_OUTPUT_SECONDARY`), and the ROM's own lines can only be stopped by burning an eFuse.

The hub's decoder holds the text until the next zero byte, which was the end of the board's first frame. So the first frame after every reset was dropped with the text. Seen before the fix:

- `hsn usb list` said `no Identity yet` for a board that was running. The hub asks once when the port opens and not again.
- `hsn usb add` said `the board did not answer in time` although the board had taken its key, restarted and opened a session. Running the command again, as that message says to, was refused with `another device is called gateway1`.
- The gateway's first Hello was lost, so its session opened 3 s after the add, not 1 s.

The fix is in [usb_link.cpp](../../firmware/platform/esp-idf/components/hsn_esp/src/usb_link.cpp): the board sends a zero byte before each frame as well as after it. The text is then ended and dropped by itself, and the frame behind it is read. The protocol already says a decoder skips an empty frame (section 10), so nothing changes on the hub. With the fix, a wiped board answered Identify 2 ms after the hub opened the port, and the add went as "What worked" describes. The hub still records the text as rejected frames (`tooLong`, two for each add): that is expected.

**Seen, not changed**

- **With no radio the gateway logs `receive failed 3` once a second, without end.** That is one log record a second in the hub's database. Expected with nothing wired; if it is ever seen with a radio connected, the rate needs a limit.
- **The status says a cell is fitted when none is** (`cellFitted: true`, ‡ 9). The charger's output with no cell reads above the 3,000 mV threshold.
- **`hsn usb list` shows `PAIRED no` after a successful add** until the hub restarts. The hub keeps the Identity from before the pairing and does not ask again after the board restarts.
- **`hsn devices` shows `LAST SEEN never`** for a gateway with an open session and status reports.
- **The noise reading is −128 dBm** with no radio.

**Useful for the next steps**

- The boot text on USB-OTG1 can be read with one cable, by opening the port while the hub is stopped. It shows the bootloader's partition table and the app's version. The firmware's own `hsn:` lines (step 2) are on the console only, so they need the second cable in USB-UART1.
- Stop the hub before flashing; it holds the port.
- Both images were rebuilt with the fix: 1,272,128 bytes (default) and 1,306,416 bytes (bench).

Left as it stood: the board is `gateway1` (device 2) in `/Users/dimitri/hsn-bench`. A removed `#1-gateway1` row is there too, from the first try. Not done: the boot log of step 2 and everything that needs a radio.

### Firmware update over USB, same board (2026-12-01)

Step 7.1 and 7.2 on the gateway, with nothing wired: an image built as 0.1.1 (1,272,128 bytes), added with `hsn firmware add … --own --version 0.1.1`, then `hsn rollout start 1 --pilot gateway1`. The update did not finish. Three faults showed; none is fixed yet.

**What worked.** The hub offered the image, the board checked the signed header and pulled the file over USB, and the hub showed the progress. After each restart the board resumed from its last 64 KB checkpoint, not from zero.

**Fault 1: the download is about twenty times slower than it should be.** 1.25 MB took 5 minutes 20 seconds, about 4 KB a second. The board logged `link rx dropped`, one more every 2 seconds, for the whole download. The cause, from the code: the board asks for 4 pieces at a time (`kGetsOnLinks`) and its link holds 4 received packets (`kLinkReceiveQueue`), but the packet being handled keeps its place until the handler returns ([waiter.cpp](../../firmware/platform/esp-idf/components/hsn_esp/src/waiter.cpp), `release_delivered`). So about once in each 4 KB sector a piece finds no room, is dropped, and is asked for again only after the 2-second wait (`kReaskOnLinks`). Both numbers are in the core.

**Fault 2: an image over 1 MB can never pass its hash check.** With the last sector written, the board restarted with fatal error 1 (`busy_loop`) and did so 12 times in a row, 7 seconds apart, each time fetching the last 27 KB again. The cause, from the code and not yet confirmed on the console: the hash is taken 4 sectors at a step with the next step due 1 ms after the step began ([update_transfer.cpp](../../firmware/core/src/device/update_transfer.cpp), `hash_step`). Reading and hashing 16 KB takes longer than 1 ms on the chip, so every step finds its time already past. The runner counts that as a busy loop and restarts after 64 in a row ([runner.cpp](../../firmware/core/src/device/runner.cpp)). This image has 311 sectors, which is 78 steps. Any image over 1,048,576 bytes fails the same way; the tests on a computer do not see it because their clock does not move during a step.

**Fault 3: after the twelfth restart the board went silent and could not be reset over USB.** Its last message was at 21:47:03. The port stayed listed on the Mac, but the board sent nothing, the reset lines did nothing, and `esptool` could not connect ("No serial data received"). The hub marked the gateway offline a minute later. The cause is not known: the console was not connected. It needs the RESET button or a replug, and the second cable in USB-UART1 to see what the console says if it happens again.

Also seen: the rollout still showed `fetching` after the gateway went offline, and `hsn status` still showed `SESSION yes`.

### The update again, with faults 1 and 2 fixed (2026-12-01)

Branch `m3-download-timing` (commit `556532a`) asks for 3 pieces at a time, one fewer than the receive queue holds, and leaves 50 ms between hash steps. The board was flashed with that build as 0.1.0, and a 0.1.2 build of the same branch was rolled out to it.

| Stage | Seen |
| --- | --- |
| Download | 1,272,256 bytes in about 20 seconds, where it took 5 minutes 20 seconds before. No `link rx dropped` line |
| Hash check | Passed: `firmware_verified` |
| Install | The board restarted into 0.1.2 and the hub showed it `onTrial` |
| Trial | Not confirmed. A gateway confirms a new image only once its radio receives, and no radio is wired. That is the design working |
| Rollback | Exactly 5 minutes after the restart the board logged `trial deadline`, restarted into 0.1.0 and logged `rolled back`. The hub recorded `firmware_rolled_back`, paused the rollout and raised a notification |

So faults 1 and 2 are fixed on the board, and the rollback of step 7.5 works: a new image that cannot do its job goes back to the old one by itself.

**Fault 4, new: the board restarted 8 times during the fast download.** The restarts were 2.0 seconds apart, each with fatal error 1 (`busy_loop`). The download went on from its checkpoint each time and still finished. The cause, from the code: the board's main loop takes a waiting packet before it serves a timer that has fallen due ([waiter.cpp](../../firmware/platform/esp-idf/components/hsn_esp/src/waiter.cpp), `wait`). While packets arrive back to back, a due timer is never served, the runner counts each turn as a busy loop, and after 64 packets it restarts. A gateway with no radio has a timer due every second (its receive retry), which is why it showed every 2 seconds. With a radio the timers are rarer, but the fault is the same. The first run did not show it because its download stopped for 2 seconds in every sector.

Fault 3 (the silent board) did not come back in this run.

**Fault 4 fixed and run a third time.** Commit `443baaf` on the same branch makes the runner serve one due timer after a packet when a timer was already due ([runner.cpp](../../firmware/core/src/device/runner.cpp), `deliver`). With that build on the board, a 0.1.3 image downloaded in about 12 seconds with no restart and no dropped packet, passed its hash check 4 seconds later, and installed. The only restart was the install itself, with no fatal error stored. The trial then ended as before: with no radio the gateway does not confirm.

### The radio wired to the gateway (2026-12-02)

One Wio-SX1262 board with its antenna, wired to the gateway board with the 11 wires above, female-to-female, no breadboard. The radio board is not printed with J1 and J2; its pins carry their signal names, so it was wired by name. Two cables: USB-OTG1 for the hub and USB-UART1 for the console.

| Check | Seen |
| --- | --- |
| First boot | `board olimex-esp32-s3-devkit-lipo+wio-sx1262`, `radio ready`, `key loaded`. No `radio did not configure`, so the TCXO and regulator settings hold (‡ 2, ‡ 3) |
| Receive | The `receive failed 3` line that came once a second with no radio is gone. No warning or error line on the console in the whole run |
| Status | The gateway's status now carries a noise reading: -88 dBm, twice, 50 seconds apart |
| Update | Image 3 (0.1.3) rolled out to the board on the fixed 0.1.0. From `rollout start` to `confirmed` took 22 seconds. One restart, the install; the board came up on 0.1.3 with `radio ready` and the hub shows 0.1.3 |

So step 2 passes on this board, and the trial now ends the right way: with its radio receiving, the gateway confirms the new image and keeps it.

**Channel survey.** The site had no channel chosen, so `hsn site survey` was run with this one gateway. It took 7 minutes 12 seconds: the hub sent new settings for each channel in turn and read five statuses on each. Give the command no short `--timeout`; its own limit is 10 minutes.

| Channel | Median noise | Highest |
| --- | --- | --- |
| 868.1 MHz | -96 dBm | -95 dBm |
| 868.3 MHz | -88 dBm | -88 dBm |
| 868.5 MHz | -86 dBm | -85 dBm |

The hub chose 868.1 MHz and left the gateway on it. The five readings on each channel were identical, so the source is steady. The board sat beside the computer and the Wi-Fi router; the survey has not been repeated with the board moved away, so whether the 8 to 10 dB on the upper two channels comes from the desk or from the board itself is not known.

**Power set to 14 dBm.** `hsn gateway set gateway1 power=14 siren-power=14` gave settings version 6, and the board's next status carried version 6. The site's own figures stay at 22 dBm (`hsn site show`): they come from the hub's rules, no command changes them, a new gateway starts from them, and the hub's estimate of a sensor's reply rate uses them.

This change was made on a wrong reading and is not needed for the rules. A gateway sends only on 869.525 MHz (D104), where the limit is 27 dBm, and 22 dBm there is the design: the faster reply rates assume it (D108). The 14 dBm limit is for what sensors send on 868.1, 868.3 and 868.5 MHz. Both powers were set back to 22 dBm the same day (settings version 7, reported by the board).

**Fault 5: the hub on the Mac did not open a board plugged in while it ran.** The gateway's cable was pulled at 15:13 UTC; the hub marked it offline one minute later and raised `gateway_offline`, as it should. The board came back at about 15:20 through a different USB socket of the Mac, so with a new name (`/dev/cu.usbmodem1101`, before `/dev/cu.usbmodem101`). For over two minutes the hub did not open the port: `hsn usb list` said `no USB boards`, nothing held the port open, and no failure was recorded. Restarting the hub found the board at once and the session came up in seconds. The hub is meant to list the ports again when `/dev` changes ([usb-watch.ts](../../hub/src/shell/links/usb-watch.ts)). Not known: whether the watch on `/dev` never fires on macOS, or whether only a new port name is missed; yesterday's board resets on an unchanged name were picked up within a second. Not tried on Windows, which has its own watcher.

**Fault 5 fixed and tried.** Branch `hub-usb-plug-detect` (commit `6b932c1`): on macOS the hub reads the names in `/dev` every 2 seconds and lists the ports again when the `cu.` names change; Linux and Windows are unchanged. With that hub running, the gateway's cable was pulled and plugged into another socket of the Mac. The port came back as `/dev/cu.usbmodem101`, the hub sent `Identify` to it with no restart, and the session was proven 0.3 seconds later.

With the console cable out and the board on the other socket, the noise on 868.1 MHz read -101 dBm (highest -96), 5 dB lower than during the survey.

### Gateway and sensor over the radio (2026-12-04)

A second board (chip `e83dc1f5bc98`) was wired with its radio and antenna only: no door contact, no cover jumper, no piezo, no console cable. Both boards sat side by side on the Mac, each on one cable in USB-OTG1. The sensor was flashed with 0.1.0 built from `main` at `443baaf` and added with `hsn usb add /dev/cu.usbmodem2101 --name door1 --role sensor`. The gateway stayed on 0.1.3. No siren was wired, so "alarm" below means the hub's alarm decision and its notification, with nothing sounding.

**First packet (step 4).**

| Check | Seen |
| --- | --- |
| Started over the radio | 0.6 s after `usb add`: `gateway1` forwarded it and the hub replied 87 ms later |
| The reply is heard | The next heartbeat carried the settings version the reply gave |
| Signal, boards side by side | -9 to -16 dBm, SNR 11 to 13 dB at DR5; -15 dBm, 11 dB at DR3. One metre apart was not tried |
| Reply time | The hub's transmit record follows a door or cover report by 84 to 92 ms at DR5 (37 replies) and by about 262 ms at DR3. A heartbeat reply goes out 1.08 s after the heartbeat |

**The door without a contact.** Nothing was wired to GPIO2 or GPIO7, so the door and cover were driven from the firmware. A bench option, `CONFIG_HSN_BENCH_DOOR_CYCLE` (set by `sdkconfig.doorcycle`, built in `build/doorcycle`), holds both pins closed with the chip's own pull-down and switches the pulls on a timer: the door reads open from 75 s to 120 s of every 120 s since start-up, and the cover reads open for 15 s every 480 s. The pin interrupt, the settling time and the reports are the real ones; only the reed contact and the lever switch are not exercised. The option is off by default and must never be set on a board with a contact fitted.

Two other ways were tried first and dropped. Switching the pulls from the Mac through the board's debug port (OpenOCD on USB-OTG1) changes the pin, but halting the chip restarts or stops the firmware. And a board restarted with GPIO2 connected to nothing sent a stream of door reports: 130 in 24 s, then about 100 in 21 s, each answered. The airtime rules of protocol.md ("Airtime budgets") then applied as written: the sensor later logged `heartbeat skipped x20` and `past airtime limit`. So a floating door input is covered by the design, but only after the hour's 36 s of airtime are spent.

**Door to alarm (step 5, without the siren).**

| Case | Seen |
| --- | --- |
| Arm with the door open | Refused, exit 3: `a door is open; arm with --continue to arm it when it closes` |
| `arm --all --continue` | `waitsForDoorToClose`, then armed by the door's closing report |
| Door opens while armed | `countdown_started` and a reply with 30 s left; the sensor's next heartbeat has `buzzing`; the alarm 30.000 s after the opening |
| Disarm 6 s into the countdown | Countdown cancelled, the disarmed notice sent twice 2.0 s apart. The sensor was buzzing 4 s into the countdown and not at its next heartbeat 13 s after the notice |
| Hub restarted 9 s into the countdown | Down 4 s. The next reply gave the time left and the alarm came 30.004 s after the opening |
| Late door report | A report that arrived with an age of 11 s started the countdown with 19 s left (D106) |
| Cover opens, disarmed and armed | `tamper_opened` with its notification, critical while armed; `tamper_closed` 15 s later. A repeat inside 10 minutes raises no second notification, as designed |
| Soak, 28 minutes | 14 cycles one after another: 7 ran to the alarm, each 30.002 to 30.005 s after the opening, and 7 were disarmed at 10 s and stayed cancelled. All 47 packets from the sensor arrived (counters 65 to 111, none missing, no retry) |

**Things going wrong.**

| Case | Seen |
| --- | --- |
| Hub stopped while armed, door opens | The sensor got no reply, buzzed, and logged `local alarm` 30.0 s after the opening. Its first report after the hub returned had `localAlarmSounded`; the hub raised `local_alarm_reported` and counted the two door changes it missed |
| Gateway held in reset for 100 s while armed | `gateway_offline` 60.0 s after its last packet. The sensor sounded its own alarm as above. The gateway's session was proven 8 ms after its Hello when it returned |
| Sensor stopped while armed | `sensor_silent`, critical, 105.0 s after its last packet (5 heartbeats of 15 s plus 30 s). On restart its Started was answered with `armed` |
| `hsn site set channel=` with a sensor paired | Refused: `channel and rate change over the air now: hsn site change` |

**Settings and moves.**

| Case | Seen |
| --- | --- |
| `sensor set door1 heartbeat=1` | Delivered in the next heartbeat reply; heartbeats then came every 15.0 s |
| `site change channel=868.5 rate=DR3` | Announced in a heartbeat reply, confirmed by the sensor, gateway switched, and the sensor's next door report arrived on the new settings at its 2.4 s retry, as protocol.md says. 32 s in all. An alarm cycle at DR3 then passed |
| Back to 868.1 MHz, DR5 | 3 minutes 14 seconds, because the sensor was skipping heartbeats for airtime and only door reports carried the announcement |
| `device remove door1`, then `usb add` again | Its packets were rejected as `unknownAddress`. Paired again as device 4 with a new address; Started over the radio 0.6 s after the command |

**Fault 6: the gateway's USB link drops for a moment several times an hour.** The gateway logged `connection failed 0` (`link_down`, USB) at 14:38, 16:09, 16:22, 17:07, 17:36 and 17:53 UTC with the cable untouched. `UsbLink::poll` reports the link down on a single reading of `usb_serial_jtag_is_connected()` as false. The gateway then ends its session, drops the transmit requests it holds, and says Hello again; the hub welcomes it within about a second. At 16:22 a reply in flight was lost (the hub's record shows no result), and the sensor's door report was answered at its 2 s retry instead. At 17:07 one heard packet was not forwarded (`not connected 0`).

**Fault 6 fixed, not yet proven.** The Mac never saw the port close at those moments (the hub did not open it again, and the system log has no USB event), and ESP-IDF's own source says its check, 4 ms without a start-of-frame, can misfire when a tick is handled late. Commit `76e7eeb` counts the link as down only when it has stayed down for half a second; a pulled cable is still caught. Built as 0.1.4 and put on the gateway by cable, it ran 57 minutes with no `connection failed 0`. The boards were then unplugged. Before the fix there were about two an hour, so an hour without one is not yet proof.

**Fault 7: a sensor armed by its door closing is told so late.** With `arm --continue`, the reply to the closing report that arms the sensor still carries the old settings version with `armed` false (16:27:28, 16:35:28). The sensor learns it is armed at its next heartbeat reply: 5 s later with a 15 s heartbeat, up to 3 minutes with the default. Until then it would not sound its own alarm if the hub were lost.

**Fault 7 fixed and tried.** Commit `ea72878`: the sensors module built the reply before the arming made by the same report had reached the sensor's settings. With that hub on the boards, the reply to the closing report said `armed` with the next settings version, 88 ms after the report. Commit `a376188` covers the same fault for a late report of a door that was open at arming.

**Fault 8: a sensor is called silent seconds after its gateway returns.** While a sensor's only gateway is offline its silence is held back and looked at again one heartbeat interval later (`onSilence` in `hub/src/core/sensors/handle.ts`). At the first look after the gateway is back, the sensor is declared silent at once: here 12 s after the gateway's return and 18 s before the sensor's next packet, as a critical notification because it was armed.

**Fault 8 fixed, not yet tried on the boards.** Commit `134e772`: a sensor whose silence was held back gets one full silence period from the moment the hold ends.

**Fault 9: the test suite talked to the boards.** Hubs started by tests opened every port with Espressif's vendor number, so each test run on the Mac sent `Identify` to both boards: the bench hub logged 71 identities it never asked for, and the gateway said Hello 24 times in 3 minutes. Even `--no-usb-watch` listed and opened them once at start. Fixed in commit `1bd2b59`: with `--no-usb-watch` only the `--serial` paths are opened, and a hub refuses to start under the test runner with discovery on. During a full unit run afterwards, 653 samples showed only the bench hub holding the two ports.

**Points for a decision, and what was decided on 2026-12-04.**

- **A door opened and closed while armed, with every report lost, raises nothing.** The hub was stopped across an opening and a closing. The next report showed one door change missed; the hub recorded `door_changes_missed` and sent no notification (`notify/table.ts` has no row for it). The sensor did not sound its own alarm either, because it had not yet been told it was armed. hub-design.md's "A heartbeat never starts a countdown" says M2 adds a critical notice while armed; m2-design.md lists only `door_state_unexpected`. **Decided (D148):** a critical notification that says about when, not an alarm. Built in commit `19c1681`; the window is in the decision's detail and in `hsn log`.
- **A removed sensor can still think it is armed.** `device remove` deletes the key at once. A sensor last told `armed` never hears the disarm or the removal, so it buzzes and sounds its own alarm at each opening until it is reset. The command gives no warning of this. **Decided (D149):** a removed device is told with a new message, Removed (0x85), and forgets its pairing. The firmware's side is commit `b0e35eb`.
- **`hsn status` does not show a silent sensor.** After `sensor_silent` the table still said `armed closed`. **Fixed** in commit `777aa2a`: a `CONTACT` column, `ok` or `silent`.
- **Skipped heartbeats delay everything the hub sends.** With 15 s heartbeats at DR3 the sensor went under a fifth of its airtime and sent no heartbeat for the next 21 minutes, until it was paired again; skipping is as designed. In that time arming, settings and a site move reached it only in replies to door and cover reports. **Decided (D150):** heartbeats never stop; short of airtime they come no closer together than 5 minutes. The firmware's side is commit `6002e0b`.

### The decisions of 2026-12-04 on the boards, and Wi-Fi details over the radio (2026-12-07)

Both boards were flashed by cable with 0.1.5 built from `main` at `51d9117`: the gateway as before, the sensor with the bench door option. The hub ran from `main`, and from 11:37 UTC from `9693dce`. No siren was wired. The site's Wi-Fi was set to a made-up network that does not exist, so "could not join" below is the expected answer. Times are UTC.

**What was decided or fixed on 2026-12-04, now tried.**

| Case | Seen |
| --- | --- |
| A door opened and closed while armed with every report lost (D148) | The hub was stopped for 100 s across an opening and a closing. The sensor's next report gave `door_changes_missed` with 2 changes and the window they fell in (09:54:59 to 09:57:26), as a critical notification, beside `local_alarm_reported` |
| The gateway away for 701 s while armed (fault 8) | `gateway_offline` 60.0 s after its last packet. After its return no `sensor_silent` was raised; the sensor's next report arrived 44 s later |
| Heartbeats when short of airtime (D150) | At DR2 with 15 s heartbeats the sensor went short of airtime after 13 minutes. Heartbeats then came 300.46 s apart (4 intervals seen in two runs); door and cover reports went on in between, and the hub raised no silence |
| Silence is never called sooner than 630 s | The sensor, armed and on 5-minute heartbeats, was held in reset: `sensor_silent`, critical, 630.002 s after its last packet |
| A removed sensor is told (D149) | `device remove door1` left it as `removing`. Removed (0x85) answered its next two packets 15 s later, and it sent nothing more. 45 s after that the hub recorded `device_told_removed` and deleted the key. `usb add` paired the same board again, with no erase, as device 5 with a new address |
| The countdown's seconds in a late reply | A heartbeat reply sent 1.08 s after the heartbeat said 14 s with 13.58 s left; at the heartbeat's arrival 14.66 s were left |
| The USB link (fault 6) | No `connection failed 0` in the 1 hour 20 minutes the gateway was plugged in and running on 0.1.5, on top of the 57 minutes on 0.1.4. Still short of proof |

**Wi-Fi details to devices already paired (D151, [wifi-setup-design.md](../wifi-setup-design.md) section 3).**

| Case | Seen |
| --- | --- |
| To the gateway on USB | `hsn site wifi` sent Wi-Fi details (0x86); the gateway's Hello 10 ms later reported that it holds version 1 |
| To the sensor over the radio | An update was offered so that the sensor would ask. Its update query said Wi-Fi version 0; the hub sent the details 112 ms later; the sensor's next query, 102 ms on, said version 1 and the offer followed. The sensor then tried the network for 31 s and reported that it could not join, and the rollout held it as needing a phone |
| After a power loss | Both boards still reported version 1 when they were plugged in again an hour later |
| A sensor paired after the change | Its first Started already reported the current version, from the pairing data |
| The password | In no hub log line and in no `hsn log` output |

**Site moves.** To DR2: 54 s. Back to DR5: 30 s once the sensor was sending again.

**Fault 10: a sensor that lost power looked as if it had missed hundreds of door changes.** The sensor keeps its door change count, with its settings version, in memory that survives a reset and is lost with power. After the boards were unplugged and plugged in again the count started from 0. The hub compared it with the count it held and recorded `door_changes_missed` with 211 changes, twice, as a critical notification because the sensor was armed. A battery change would do the same in a home. The `door_state_unexpected` raised by the same heartbeat was true: the door had closed while the board had no power.

**Fault 10 fixed.** Merge `9693dce`: a Started with settings version 0 or a power-on reset cause clears the count the hub holds, and a status that carries settings version 0 is not judged on its count; the door's state is still compared ([hub-design.md](../hub-design.md) section 7). On the boards, a restart that came up with settings version 0 and count 0 raised neither record. The power-loss order itself was not run again on the boards; scenario tests cover it. One gap is left: a hub restart between such a Started and the sensor's next status reloads the old count.

**Small things seen.**

- Releasing a board from a reset held through its debug port left it stopped once more; a second reset through the same port started it. This is the bench method, not the firmware's own restart.
- `hsn usb list` went on showing a removed board as paired to this hub, because it shows the last Identity the board gave.
- `hsn log` does not show the packets received from a device while it is `removing`.
- The sensor's log text for "Wi-Fi details not joined" is 27 bytes, longer than the 24 a log entry carries over the radio; it is to be shortened at the next firmware change.

**Not tried:** the siren, a real Wi-Fi network (so no update was fetched), and reading a saved Wi-Fi password from the hub computer, which waits for the trial on a Windows PC.

### Hub stopped for 95 minutes, the gateway's first Hello, and a reset loop that failed (2026-12-09)

The hub ran from `main`. The sensor stayed on 0.1.5 with the bench door option. Times are UTC.

**Fault 3 (a gateway that answers nothing after the hub was away) was not reproduced.** It had been seen again on 2026-12-07. The hub was stopped from 10:24:31 to 11:59:46 with both boards plugged in throughout. The gateway gave its Identity within 6 s of the start and had a session about 22 s after it, after one `no usb welcome` round. The cause of fault 3 is still unknown.

**The gateway's first Hello came late; fixed in 0.1.6.** A gateway that had given up on the cable sent Hello only in a 10 s window every 30 s, so a hub that started between windows waited up to 30 s. Merge `209195c`: an Identify from the hub starts a Hello window at once when the gateway has no session, at most once in 30 s. The gateway was flashed by cable with 0.1.6 built from that commit. Time from the hub's start to `session yes` in `hsn status`, after the hub had been stopped for the time given:

| Gateway firmware | Hub stopped for | Session after |
| --- | --- | --- |
| 0.1.5 | 60 s | 30.7 s |
| 0.1.5 | 45 s | 1.9 s |
| 0.1.6 | 45 s | 0.6 s |
| 0.1.6 | 60 s | 4.2 s |
| 0.1.6 | 75 s | 3.6 s |
| 0.1.6 | 90 s | 6.4 s |
| 0.1.6 | 105 s | 30.3 s |

On 0.1.6 the Hello reached the hub within 3 ms of the Identity in all five runs, and the Welcome and settings went out in the same millisecond. The rest of each time is the wait for the gateway's next packet, which is what proves the session to the hub: a sensor packet it forwards, or its own status every 30 s. The 30.3 s run had no sensor packet in that time. A gateway that sent its status straight after a Welcome would remove the wait; nothing depends on it, because any sensor packet does the same.

**Missed door changes across these restarts.** The door changed every 15 to 45 s throughout. The 95-minute stop gave one `door_changes_missed` with 95 changes. Four of the short stops gave one with 1 or 2 changes, each with a window inside the time the hub was stopped; the other stops gave none. These sizes fit the stops, so none looks like the false record that merge `640d034` removed, but the true number of changes in each stop was not counted separately.

**A loop of 30 sensor resets through the debug port did not run.** Two resets happened. At the second, OpenOCD timed out waiting for the processor to halt, and from the third on it could not open the board's USB interface (`LIBUSB_ERROR_IO`). The sensor went on working over the radio, but its cable port has given no Identity since. It needs to be unplugged and plugged in again. Neither of the two resets raised `door_changes_missed` or `door_state_unexpected`. The first reported reset cause 4 with a fatal error code, at the moment of the debug reset; this was not looked into.

**Browsers against this hub.** Safari on this Mac was linked as a new client and reconnected from a fresh page with one tab open (the wrapped key form, [K1-browser-key.md](K1-browser-key.md)).

### Both boards on 0.1.6, and 30 sensor resets with the hub running (2026-12-09, afternoon)

The sensor was unplugged and plugged in again, then flashed by cable with 0.1.6 (bench door option). The hub ran from `main` at `8c0231e`.

**30 resets of the sensor, 50 to 110 s apart, over 42 minutes, with the door changing every 15 to 45 s.** Each reset was made through the cable's control lines (RTS held for 150 ms with DTR off), which needs no debug port. The hub recorded a Started with reset cause 11 after every one, each with fatal error 0. It recorded no `door_changes_missed`, no `door_state_unexpected` and no `sensor_silent` in that time. So a sensor that restarts without losing power raises no false record (fault 10's other half).

**A fault this showed, fixed: on a Mac the hub did not open a board's port again after the board reset.** The port goes and comes back under the same name within a second or so. The hub reads the names in `/dev` every two seconds and scanned only when they changed, so it never saw the change, and `hsn usb list` lost the board until the hub restarted. Commit `8c0231e`: a port the hub had opened, found closed while its name is still there, is opened again, for at most five polls in a row. With the fix the hub gave Identify and got the sensor's Identity after each of the 30 resets. Linux and Windows learn of the change from the system and were not affected.

**The hub stopped once without a record, and the cause is not known.** At 12:41 the sensor was plugged in again after the failed debug-port resets of the morning had left its port giving no Identity. The hub recorded the sensor's Started and nothing after it; it was found not running, with nothing on its error output, and its next start recorded a stop that was not clean. A second unplug and plug at 13:14, with the hub running the fix above, did no harm: the hub recorded the power-on Started and the Identity a second later.

## What these parts cannot test

- Pairing and firmware transfer over Bluetooth (no display to show the code).
- Deep sleep, sleep current and battery life (no cell, no profiler). The sensor's sleep path stays unproven.
- Heartbeat timing on a crystal.
- Range. That needs the boards away from USB power.
- A real siren's current. The LED shows only that the output switches.

## Datasheet check

Checked on 2026-11-27 against "DS_SX1261_2 V2-2" (Rev 2.2, 118 pages, dated December 2024), fetched from the address in [hardware-notes.md](../hardware-notes.md) (`[sx-ds]`). Read in full: section 8 (reset, SPI, BUSY, interrupts), 9.1 to 9.3 (start-up, calibration, sleep), 12 (register map), 13 (every command), 14.2 to 14.5 (set-up sequences and command order) and 15 (known limitations). Compared with `sx1262.hpp`, `sx1262.cpp` and `radio.cpp` under `firmware/platform/esp-idf/components/hsn_esp/`.

### Command codes and arguments: all match

| Command | Code | Arguments as the driver sends them | Datasheet |
| --- | --- | --- | --- |
| SetSleep | 0x84 | 0x04 warm, 0x00 cold | 13.1.1 |
| SetStandby | 0x80 | 0x00 for STDBY_RC | 13.1.2 |
| SetTx | 0x83 | 3 bytes of timeout; 0 means none | 13.1.4 |
| SetRx | 0x82 | 3 bytes of timeout; 0xFFFFFF continuous | 13.1.5 |
| StopTimerOnPreamble | 0x9F | 0 or 1 | 13.1.6 |
| SetCAD | 0xC5 | none | 13.1.8 |
| SetRegulatorMode | 0x96 | 0 LDO, 1 DC-DC | 13.1.11 |
| Calibrate | 0x89 | 0x7F, all seven blocks | 13.1.12 |
| CalibrateImage | 0x98 | 0xD7, 0xDB for 863–870 MHz | 13.1.13, Table 9-2 |
| SetPaConfig | 0x95 | duty cycle, hpMax, deviceSel 0 (SX1262), paLut 1 | 13.1.14 |
| WriteRegister | 0x0D | address high, low, data | 13.2.1 |
| ReadRegister | 0x1D | address high, low, one status byte, then data | 13.2.2 |
| WriteBuffer | 0x0E | offset, data | 13.2.3 |
| ReadBuffer | 0x1E | offset, one status byte, then data | 13.2.4 |
| SetDioIrqParams | 0x08 | IRQ mask, DIO1, DIO2, DIO3 masks, 2 bytes each | 13.3.1 |
| GetIrqStatus | 0x12 | one status byte, then 2 bytes | 13.3.3 |
| ClearIrqStatus | 0x02 | 2 bytes | 13.3.4 |
| SetDIO2AsRfSwitchCtrl | 0x9D | 1 | 13.3.5 |
| SetDIO3AsTCXOCtrl | 0x97 | voltage code, 3 bytes of delay | 13.3.6 |
| SetRfFrequency | 0x86 | 4 bytes, frequency × 2^25 / 32 MHz | 13.4.1 |
| SetPacketType | 0x8A | 0x01 LoRa | 13.4.2 |
| SetTxParams | 0x8E | power, ramp 0x04 (200 µs) | 13.4.4 |
| SetModulationParams | 0x8B | SF, 0x04 (125 kHz), 0x01 (4/5), low-rate flag | 13.4.5.2 |
| SetPacketParams | 0x8C | preamble (2 bytes), 0x00 explicit header, length, 0x01 CRC on, 0x00 standard IQ | 13.4.6.2 |
| SetCadParams | 0x88 | symbol code, peak, minimum, exit mode 0, 3 bytes of timeout | 13.4.7 |
| SetBufferBaseAddress | 0x8F | TX base, RX base | 13.4.8 |
| SetLoRaSymbNumTimeout | 0xA0 | one byte | 13.4.9 |
| GetRxBufferStatus | 0x13 | status, then length, then start pointer | 13.5.2 |
| GetPacketStatus | 0x14 | status, then RSSI, SNR, signal RSSI | 13.5.3 |
| GetRssiInst | 0x15 | status, then one byte | 13.5.4 |
| ClearDeviceErrors | 0x07 | 0x00, 0x00 | 13.6.2 |

Also confirmed:

- **Interrupt bits** 0, 1, 2, 4 to 9 as in `sx1262.hpp` (Table 8-4, Table 13-29).
- **Registers:** sync word 0x0740 and 0x0741, private network 0x14 and 0x24; TxModulation 0x0889; TxClampConfig 0x08D8; RTC control 0x0902; event mask 0x0944; IQ polarity 0x0736 (Table 12-1).
- **The four workarounds of section 15** are applied as written: bit 2 of 0x0889 set before each transmit at 125 kHz; bits 4 to 1 of 0x08D8 set after every cold start; 0x0902 cleared and bit 1 of 0x0944 set after every timed receive; bit 2 of 0x0736 set for standard IQ.
- **Command order** (14.5): SetPacketType, then SetModulationParams, then SetPacketParams. The driver keeps it.
- **Start-up with a TCXO** (9.2.1, 13.3.6): SetDIO3AsTCXOCtrl, then a full calibration, then clearing the expected XOSC_START_ERR. The driver does this. Voltage code 0x02 is 1.8 V.
- **Readings:** signal power is minus the RSSI byte over 2; SNR is a signed count of quarter decibels.
- **Timing:** reset low for 200 µs against "typically 100 µs" (8.1); no SPI for 600 µs after SetSleep against "around 500 µs"; a 20 ms bound on a cold start of 3.5 ms (Table 8-2); a timed receive clamped below the 262 s maximum.
- **The sensor's symbol timeout of 4** is a valid value (even numbers up to 64).
- **Low data rate optimisation** on at SF11 and SF12 at 125 kHz, as 13.4.5 advises.

The comments in `sx1262.hpp` now mark these values (P) with the section numbers above (commit `b92db05`).

### Three points the datasheet raises

**1. A missed interrupt can leave the gateway deaf until its next transmit.** The driver takes radio interrupts from the rising edge of DIO1 only. The datasheet says a DIO with several interrupt sources "remains set to one until all bits mapped to the DIO in the IRQ register are cleared" (13.3.4). `EspRadio::service` reads the flags and then clears only those it read. If a second interrupt is raised between the read and the clear (the end of a packet arriving while its header interrupt is being handled late), DIO1 never falls, so it never rises again, and that event and every later one is lost. The same happens if the queue is full when the edge arrives. A new operation clears every flag, so a gateway recovers at its next transmit and a sensor at the end of its listen window. The window is a few hundred microseconds per packet, so this is rare, and worse on a busy main task. The level of DIO1 is re-checked today only after light sleep (`waiter.cpp`). **Fixed 2026-11-27 (commit `b92db05`):** when nothing is queued and an operation is under way, the waiter reads DIO1's level and services the radio again while it is still high, at most once every 10 ms, and does not take light sleep meanwhile. Proven by building only; the bench has not exercised it.

**2. The oscillator's start time is added to every transmit, receive and channel check.** With the TCXO driven from DIO3, the chip waits the programmed delay (5 ms here) each time it leaves STDBY_RC for TX or RX (13.3.6, its note). So a transmission starts about 5.1 ms after SetTx, and a receive window opens about 5.1 ms after SetRx. Nothing in the firmware allows for this. Sensor and gateway use the same module and the same delay, so their windows shift together and packets should still meet; the gateway's target of sending within ±1 ms of a given time (‡ 26) will be off by this much until it is allowed for. Two things follow:
- The comment in `sx1262.cpp` that BUSY falls "well under a millisecond" after a command is wrong for these three: it stays high about 5.1 ms. The 10 ms bound still holds, but a TCXO start time raised to about 10 ms would make the next command fail.
- The datasheet's remedy is to enter STDBY_XOSC before a timed operation, at 0.8 mA while waiting. Measure the real offset in step 4 before choosing.

**Worked through by reading, 2026-11-29** (on `main` as commit `a80661b`). The timeline of a sensor report and the hub's reply was worked out for every data rate, with 5 ms of start-up on each end. The findings:

- **The delay alone breaks nothing.** The sensor's receive timeout counts from the moment the radio is receiving (13.1.5, read from its figure), so the window is not shortened. The tightest case, a heartbeat reply at DR5, is detected about 38 ms before the window ends; an event reply at DR5 about 71 ms before.
- **It exposed a real fault in the sensor, now fixed.** The sensor passed 4 to `SetLoRaSymbNumTimeout`, meaning it as "symbols to confirm a preamble". The radio also uses that number to end a receive that has heard nothing after that many symbols (13.4.9, 9.6). So an empty reply window ended after four symbols, the sensor opened it again, and each reopening cost another 5 ms of start-up. At DR5 that is about 4 ms of listening in every 9 ms, against a preamble 8 ms long, so a reply could be missed. The sensor now passes 0 and lets the timer alone end the window, kept four symbols longer as before.
- **The cost of that fix, to watch on the bench.** With 0 the radio locks on the first symbol it thinks it hears. A false lock on noise stops the timer, and the receive then stays open until the port's guard resets the radio. If the sensor's log shows such resets in a quiet room, a small non-zero value with a longer window is the alternative.
- **The other places hold.** The port's 100 ms guard covers the delay; listen-before-send only gets up to 25 ms slower over five checks; the 10 ms BUSY bound allows a start time up to about 9.6 ms.
- **The gateway's ±1 ms target (‡ 26) cannot be met as written.** The radio is on air about 5.7 ms after the call even when the call is on time. The gateway accepts up to 20 ms of lateness and the sensor's windows have the margins above, so nothing fails; the target should be restated as "within the window" or the gateway should call early by the start time.

To measure with two boards and their logs: the time from `SetRx` to BUSY falling and to the timeout on an empty channel, and a reply swept across both edges of the window at each rate.

**3. The +14 dBm amplifier setting is Semtech's code, not Semtech's datasheet.** `board.hpp` uses duty cycle 0x03 and hpMax 0x02 with SetTxParams at +22. Datasheet Table 13-21 gives 0x02 and 0x02 for +14 dBm, and says those values need "a dedicated matching". The driver's values are the +14 dBm row of Semtech's reference code for its +22 dBm boards (`sx126x_pa_pwr_cfg.h`, read again today), as dev-board-choice.md records. Both are inside the limits of 13.1.14 (duty cycle at most 0x04, hpMax at most 0x07). The real output power of either setting on the Wio module is unknown, and the legal limit in most of the band is 14 dBm, so measure it when a way to measure exists.

Still open and not settled by the datasheet: whether a header error ends reception without RxDone (‡ 6). The datasheet does not say.
