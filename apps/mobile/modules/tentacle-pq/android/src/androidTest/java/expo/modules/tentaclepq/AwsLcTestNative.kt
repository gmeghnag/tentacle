// TESTS ONLY: the known-seed / raw-`dk` routes (`src/main/cpp/tpq_jni_test.c`),
// present only in the debug `.so` (-DTPQ_TEST_JNI=ON). O4 parity with iOS.

package expo.modules.tentaclepq

internal object AwsLcTestNative {
  init {
    check(AwsLcNative.loaded) { "libtentaclepq.so did not load" }
  }

  external fun kemFromSeed(seed: ByteArray, ek: ByteArray): Long

  external fun kemFromDk(dk: ByteArray): Long

  external fun kemDk(key: Long, dk: ByteArray): Boolean

  external fun sigPkFromSeed(seed: ByteArray, pk: ByteArray): Boolean
}
