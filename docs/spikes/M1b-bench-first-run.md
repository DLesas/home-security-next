# M1b: first run on the bench, with the parts bought

Written 2026-11-27, before the parts arrived. It does two things:

1. It adapts the bench checklist in [M1b-platform-layer.md](M1b-platform-layer.md) to the parts that were ordered, which are fewer than [dev-board-choice.md](dev-board-choice.md) lists.
2. It records a check of the radio driver against Semtech's SX1261/2 datasheet, which that report asks for before the first run (its ‡ 1).

The wiring and the radio have not been tried on a board. One board with nothing wired was flashed and added to the hub on 2026-12-01: see "First board on the Mac, nothing wired". "‡ n" means row n of the ‡ table in M1b-platform-layer.md.

## Short answer

- **The radio's command codes are right.** All 31 codes the driver uses, the order and size of their arguments, and every constant marked "from memory" match datasheet Rev 2.2. Nothing has to change before the first run.
- **The datasheet raises three points the driver does not cover.** One is a small fault worth fixing (a missed interrupt can leave the gateway deaf until its next transmit). Two are timing and power facts to measure on the bench. See "Datasheet check".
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
