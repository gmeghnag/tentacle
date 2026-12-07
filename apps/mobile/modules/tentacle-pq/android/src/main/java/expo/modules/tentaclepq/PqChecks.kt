// The checks the aws-lc backend applies, ported from `ios/PqCore/PqCore.swift`
// (`PqChecks`, `PqFailure`) so iOS and Android refuse the same inputs with the
// same fixed literals (docs/feat/pq-native-android.md).

package expo.modules.tentaclepq

/**
 * A refusal. `message` is one of a CLOSED set of literals naming the check that
 * failed (a field and its size); it never carries key material, so the bridge
 * may forward it.
 */
class PqFailure(override val message: String) : Exception(message)

object PqChecks {
  fun check(field: String, value: ByteArray, length: Int) {
    if (value.size != length) throw PqFailure("$field must be $length bytes")
  }

  fun checkContext(context: ByteArray, max: Int) {
    if (context.size > max) throw PqFailure("context must be at most $max bytes")
  }

  /**
   * FIPS 203 §7.2 modulus check: the 3 × 384-byte polynomial part of `ek`
   * (before the 32-byte ρ) decodes to 12-bit coefficients, each < q = 3329.
   */
  fun encapsulationKeyIsReduced(ek: ByteArray): Boolean {
    val end = minOf(ek.size, 3 * 384)
    var index = 0
    while (index + 2 < end) {
      val b0 = ek[index].toInt() and 0xFF
      val b1 = ek[index + 1].toInt() and 0xFF
      val b2 = ek[index + 2].toInt() and 0xFF
      if ((b0 or ((b1 and 0x0F) shl 8)) >= 3329 || ((b1 shr 4) or (b2 shl 4)) >= 3329) return false
      index += 3
    }
    return true
  }
}
