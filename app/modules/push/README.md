# Phone alert wording

The iOS notification service extension's wording tests must pass the same
[wording cases](wording-cases.json) as Android. Each case gives the decrypted
push content, the local home name (or null), the receipt time in milliseconds,
and the exact English title and body. Both test runners should format each
timestamp as its decimal millisecond value so the cases test template selection,
time selection, and interpolation independently of locale and time zone.

From the generated Android project, run `./gradlew :push:pushJvmTest`.
Gradle passes the shared JSON path and the English dictionary paths to
`AlertWordsTest`. JUnit runs one test per case against Android's `AlertWords`.
The TypeScript test checks each case against the push schema and requires a case
for every notification kind with its own English template.
