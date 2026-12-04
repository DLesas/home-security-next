package app.hsn.push

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** Checks Android's text against the cases shared with the iOS notification service extension. */
@RunWith(Parameterized::class)
class AlertWordsTest(private val name: String, private val row: Fields) {
  companion object {
    private val words =
      AlertWords(Corpus.load("push.common"), Corpus.load("push.words")) { it.toString() }

    /** Loads the shared cases and gives each result its own JUnit name. */
    @JvmStatic
    @Parameterized.Parameters(name = "{0}")
    fun cases(): List<Array<Any>> =
      (Corpus.load("push.wordingCases")["cases"] as List<*>).map {
        val row = it as Fields
        arrayOf(row["name"] as String, row)
      }
  }

  /** Compares both lines as they will be given to the notification service. */
  @Test
  fun rendersExpectedText() {
    val content = row["content"] as Fields
    val n = content["n"] as Fields
    val alert = Alert(
      hub = content["hub"] as String,
      seq = (n["seq"] as Number).toLong(),
      time = (n["atMs"] as Number).toLong(),
      kind = n["kind"] as String,
      category = n["category"] as String,
      device = (n["device"] as? Number)?.toLong(),
      critical = n["critical"] as Boolean,
      armed = content["armed"] as Boolean,
      delayed = content["delayed"] as Boolean,
      names = content["names"] as Fields,
      detail = content["detail"] as? Fields ?: emptyMap<String, Any>(),
      action = (content["actions"] as List<*>).singleOrNull() as? String,
    )
    val (title, body) = words.text(alert, row["home"] as String?, (row["receivedAtMs"] as Number).toLong())
    assertEquals("$name title", row["title"], title)
    assertEquals("$name body", row["body"], body)
  }
}
