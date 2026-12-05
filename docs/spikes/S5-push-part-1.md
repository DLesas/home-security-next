# S5: push, part 1 — what was run, and what still needs Apple's and Google's accounts

Run 2026-12-04 and 2026-12-05 on the Mac, on the iPhone 18 Pro simulator (iOS 27) and the API 37 emulator. The plan for this spike is in [m4-design.md](../m4-design.md) section 5, "Spikes S5 and S10". The spike was not run as a throwaway app: by the time it was run the Android service was built, and the iOS module and extension were built for it (`app/modules/push/ios/`), so the product's own code was measured.

## Result by step

| Step | Result |
| --- | --- |
| 1. The extension runs and decrypts on the iOS simulator | **Half.** The extension's code opens and words a push correctly (below). It was **not** run by the system: `xcrun simctl push` does not start a notification service extension on this simulator |
| 2. The extension sets the loudness | **Not measured.** It needs the extension to be run by the system. The code asks for critical when the phone allows critical alerts, and for time-sensitive otherwise |
| 3. Disarm with the app closed, on iOS | **Not measured** on the simulator, for the same reason: the action is attached by the extension. The action's code is built and its receipt rule is tested |
| 4. The Android emulator | Done earlier, through the local stand-in. Real FCM waits for the Firebase project |
| 5. Expo | **Done.** Our own config plugin (`app/modules/push/app.plugin.cjs`) adds the extension target at prebuild; `@bacons/apple-targets` is not needed. `expo-notifications` and our module live together on both systems. No package was added |
| 6. Real APNs to the simulator | **Waits** for the Apple developer account (AS1, AS2). It is now the only way to see the extension run without an iPhone |

## What was measured on iOS

- **The simulator does not run the extension for `simctl push`.** Four pushes were sent (ordinary, critical, one that cannot be opened, a missed opening), each with `mutable-content` and a literal title and body. The installed app held the extension (`PlugIns/HomePushService.appex`, extension point `com.apple.usernotifications.service`), notifications were allowed, and the push was aimed at the app. For each, the system log shows `usernotificationsd` handing the request straight to the display (`CoreSimulatorBridge … Forwarding addRequest`), with no start, crash or end of the extension, and the content was shown unchanged. Apple's Xcode 11.4 notes state this limit; real pushes through the APNs sandbox do run the extension on an Apple silicon Mac (Xcode 14 notes).
- **The extension's code is right, as far as it can be shown without the system calling it.** A separate simulator process with the extension's bundle id and rights read the app group's storage and the keychain record the app side had written, and a direct call to the Swift receiver gave the right title and body for the three valid pushes and chose the placeholder for the one that cannot be opened.
- **The same words and rules as Android.** The Swift tests pass the shared wording cases (`app/modules/push/wording-cases.json`, 26 of 26) and the published push vectors (52 of 52 expectations). The Kotlin tests run the same file.
- **CryptoKit's `ChaChaPoly` opens the hub's sealed push.** Confirmed by the vectors.

## Two differences iOS forces

Both come from one rule: iOS shows something for every push an extension receives, unless Apple grants the notification filtering entitlement.

1. **A push that cannot be opened** shows "Open the app to see this alert." Android shows nothing.
2. **A repeat of an alert already shown** shows the same sentence, quietly (no sound, no banner). Android shows nothing.

With the filtering entitlement both would show nothing, as on Android. It is asked for with the Critical Alerts entitlement (AS3).

## What decides the open points

- **The uniform envelope or envelope B (D126):** still open. Step 2 could not be measured. The uniform envelope is built; envelope B stays ready until a real APNs push has been seen at critical loudness (step 6, then S10).
- **D32, D51 on iOS:** built, proven by tests of the rules, unproven end to end.

## Needed from the Apple developer account, in order

1. Register the app's identifier and the extension's (the app's, with `.HomePushService` added), and the app group both share.
2. Turn on Push Notifications and Time Sensitive Notifications for the app's identifier.
3. Create the APNs key for the relay.
4. Ask Apple for the Critical Alerts entitlement, and for the notification filtering entitlement.

With 1 to 3, step 6 can be run on this Mac and steps 1 to 3 measured. An iPhone is needed only for S10.
