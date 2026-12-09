# K1. A browser's non-extractable key

Run 15 November 2026 on the owner's Mac by A7 (m2-design.md section 11, "Beside step 0"). Checks what section 5 assumes of a browser: Web Crypto's X25519 makes a **non-extractable** key, the key object survives in IndexedDB, `deriveBits` with it gives the Noise results the vectors expect, and Web Locks and BroadcastChannel work, on the hub's two kinds of page: HTTPS behind a clicked-through certificate warning, and the console's plain HTTP on 127.0.0.1.

## Result

**Passes in Chrome 157 and Chromium 156 on macOS, on both pages.** Safari's engine was run on 7 December 2026 and **fails one check**, storing the key object, which changed how Safari keeps its key (the section of that date below). On 15 November Safari and Firefox were **not run**: Firefox is not installed, and driving Safari needs its remote automation turned on, a system setting this run may not change. Nothing was found that makes the design's assumption wrong; until Safari and Firefox are run, section 13's "a browser that fails cannot be linked" is open for them.

## Setup

- A Node server serving one check page twice, under a strict policy (`script-src 'self'`, `style-src 'self'`, `connect-src 'self'`, no frames): over HTTPS with a self-signed P-256 certificate for 127.0.0.1, and over plain HTTP on 127.0.0.1, as the console listener is.
- The page is bundled with `bun build --target browser` from the protocol package's own `noise.ts` (A1's), so the Noise checks run the real state machine in the browser.
- Playwright drove the installed Chrome (`channel: "chrome"`) and Playwright's Chromium build, each with a persistent profile, headless. The HTTPS page was opened **without** `ignoreHTTPSErrors`: the warning page appeared and was clicked through ("Advanced", "Proceed"), as a person does.
- The code is in A7's scratch folder (`scratchpad/A7/k1/`: `page.ts`, `run.mjs`); it can move to `spikes/k1-browser-key/` if the owner wants it kept, and run again for Safari and Firefox.

## Checks

| Check | HTTPS after warning | Console (HTTP, 127.0.0.1) |
| --- | --- | --- |
| `isSecureContext`, `crypto.subtle`, `navigator.locks`, `BroadcastChannel` present | pass | pass (loopback is a secure context) |
| `generateKey({name: "X25519"}, false, ["deriveBits"])` gives a private key with `extractable: false` | pass | pass |
| `exportKey` of that key as `pkcs8`, `jwk` and `raw` refused | pass | pass |
| The key pair stored in IndexedDB (structured clone of the `CryptoKey`s), read back after a reload: still non-extractable, `deriveBits` against a fixed public key gives the same 32 bytes | pass | pass |
| The same after the browser was closed and started again on the same profile | pass | pass |
| The vectors' client static key imported as a non-extractable key (PKCS #8), used as the Noise `StaticKey` (`dh` through `deriveBits`): every IK and XXpsk3 vector of `app-noise.json` gives exactly the vector's messages, handshake hash and transport messages | pass (5 of 5) | pass (5 of 5) |
| `deriveBits` with a low-order public key (all zero) | refused, `OperationError` (Noise's `allZeroDh`, as `noise.ts` maps it) | same |
| Web Locks: a second tab's `request(..., {ifAvailable: true})` gets no lock while the first holds it; a waiting request gets it when the holder's tab closes | pass | pass |
| BroadcastChannel between the two tabs, both ways | pass | pass |

## Safari's engine, 7 December 2026

Run by the reviewer in Playwright's WebKit 27.2 (build 2388) on the owner's Mac, on the console's page (HTTP, 127.0.0.1), after the owner's Safari linked to the bench hub and at once asked to be linked again. Safari itself was not driven by a test.

| Check | WebKit 27.2 | Chrome 159 |
| --- | --- | --- |
| `generateKey({name: "X25519"}, false, ["deriveBits"])`, non-extractable | pass | pass |
| An X25519 `CryptoKey` (private or public, extractable or not) put into IndexedDB | the `put` succeeds | pass |
| The same read back | **fails**: the request's `result` getter throws `DataCloneError: The object can not be cloned.` | pass |
| An Ed25519, an ECDH P-256 and an AES-GCM `CryptoKey` put and read back | pass | pass |
| A non-extractable AES-GCM 256 key (`wrapKey`, `unwrapKey`) stored as a `CryptoKey`; the X25519 private key stored as `wrapKey("pkcs8")` bytes (64) with its 12-byte nonce; read back after a reload and opened with `unwrapKey` as a non-extractable X25519 key | pass: `extractable` is false, `deriveBits` agrees with the other side, `exportKey` is refused | pass |

So in Safari the design's direct form does not work, and the second result above was the cause of the owner's finding: the hub linked the browser, and the browser could never read its record again. The fix (commit `0bcd7f2`, m2-design.md section 5, "A client's key") keeps the key in the wrapped form where the direct form cannot be read back, chosen by trying before the hub is contacted. What the wrapped form gives up: script running on the page could call `unwrapKey` asking for an extractable key and carry the key away; with the direct form it could only use the key while it ran. The product owner accepted this for Safari on 2026-12-07.

With the fix, the app's browser tests (`app/e2e/`) pass in WebKit 27.2: 40 passed, 1 skipped (a Chromium-only test that makes Chromium fail as Safari does, which runs in the hosted Edge job).

## Firefox, 9 December 2026

Run by an engineer in Playwright's Firefox 159.0 (build 1572) on the owner's Mac, on the test harness's console page. Stock Firefox was not run.

| Check | Firefox 159.0 |
| --- | --- |
| A non-extractable X25519 `CryptoKey` put into IndexedDB and read back after a reload | pass: still non-extractable, `deriveBits` gives 32 bytes that agree with the other side |
| A non-extractable AES-GCM 256 `CryptoKey` put and read back after a reload; wrapping and opening an X25519 key with it | pass |
| Secure context, `crypto.subtle`, `navigator.locks`, `BroadcastChannel` | present |

So Firefox keeps the key in the direct form, as Chrome does. The app's browser tests pass in it: 40 passed, 1 skipped (the Chromium-only test). The first run failed on every route for a cause that was not Firefox's: a library the app uses (Zod) tried `new Function` at startup, which the content security policy refuses. Chrome and WebKit raised the same refusal without it reaching the tests; the app now turns that attempt off (`app/src/platform/zod-csp.web.ts`), and the route tests now fail on any refusal the browser reports, in every engine.

## Not checked

- Stock Firefox (Playwright's build was run, above). Safari itself was run on 9 December 2026 by the reviewer against the bench hub: it linked, and a single tab loaded afresh opened a new session. O12 ran Safari 27 by hand behind the warning for IndexedDB and `isSecureContext`, but not Web Crypto's X25519, non-extractability or Web Locks.
- A week's survival of the key (section 11 asks for it ‡): only a reload and a browser restart were run.
- A real hub's certificate and address on the home network: the page used 127.0.0.1 for both.
- Bun's own Web Crypto also makes non-extractable X25519 keys and refuses low-order keys the same way, so the app's unit tests run the same key code under `bun test` as the browser does.

## What it decides

The browser's static Diffie-Hellman is Web Crypto's `deriveBits` over a non-extractable X25519 key kept in IndexedDB (`app/src/platform/keys.web.ts`; directly where the browser can read it back, wrapped in Safari), behind the Noise code's `StaticKey` interface; no change to `noise-interface.ts` is needed. One tab holds the session, chosen with Web Locks; the others talk to it over BroadcastChannel (section 5).
