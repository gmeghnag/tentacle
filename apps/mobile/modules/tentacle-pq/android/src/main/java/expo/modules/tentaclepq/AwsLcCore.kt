// ML-KEM-768 and ML-DSA-65 through aws-lc on Android (docs/feat/pq-native-android.md),
// the Kotlin twin of `ios/PqCore/AwsLcCore.swift`: the SAME pinned aws-lc and the
// SAME C shim (`awslc/tpq_awslc.c`), reached through `tpq_jni.c`.
//
// The same rules: a one-shot, bounded (32), synchronized decapsulation-key table
// (the `dk` stays in a native `EVP_PKEY`, freed on take or eviction); every
// length checked before any native call; refusals are fixed `PqFailure`
// literals; verify never throws. The key is stored as its 32-byte seed (A6).

package expo.modules.tentaclepq

import java.util.UUID

/** The JNI surface of the Release `.so` (`src/main/cpp/tpq_jni.c`). No seed route. */
internal object AwsLcNative {
  /**
   * False on an ABI the `.so` is not built for (only arm64-v8a and x86_64 are,
   * A3): the module then answers `awsLc: false` and the JS selector refuses
   * with `update-app` before any dial, instead of failing mid-pairing.
   */
  val loaded: Boolean =
    try {
      System.loadLibrary("tentaclepq")
      true
    } catch (_: UnsatisfiedLinkError) {
      false
    }

  /** A fresh key: writes `ek`, returns the native key (0 on failure). */
  external fun kemKeygen(ek: ByteArray): Long

  external fun kemDecaps(key: Long, ct: ByteArray, ss: ByteArray): Boolean

  external fun kemFree(key: Long)

  external fun kemEncaps(ek: ByteArray, ct: ByteArray, ss: ByteArray): Boolean

  external fun sigGenerate(pk: ByteArray, seed: ByteArray): Boolean

  external fun sigSign(seed: ByteArray, msg: ByteArray, ctx: ByteArray, sig: ByteArray): Boolean

  external fun sigVerify(pk: ByteArray, msg: ByteArray, ctx: ByteArray, sig: ByteArray): Boolean
}

class AwsLcCore {
  companion object {
    const val KEM_SEED_BYTES = 64
    const val KEM_PUBLIC_KEY_BYTES = 1184
    const val KEM_SECRET_KEY_BYTES = 2400
    const val KEM_CIPHERTEXT_BYTES = 1088
    const val KEM_SHARED_SECRET_BYTES = 32
    const val SIGN_SEED_BYTES = 32
    const val SIGN_PUBLIC_KEY_BYTES = 1952
    const val SIGNATURE_BYTES = 3309
    const val CONTEXT_MAX_BYTES = 255
    const val TABLE_CAPACITY = 32

    fun kemEncaps(ek: ByteArray): Pair<ByteArray, ByteArray> {
      PqChecks.check("ek", ek, KEM_PUBLIC_KEY_BYTES)
      if (!PqChecks.encapsulationKeyIsReduced(ek)) {
        throw PqFailure("ek failed the FIPS 203 encapsulation-key check")
      }
      val ct = ByteArray(KEM_CIPHERTEXT_BYTES)
      val ss = ByteArray(KEM_SHARED_SECRET_BYTES)
      if (!AwsLcNative.kemEncaps(ek, ct, ss)) throw PqFailure("encapsulation failed")
      return ct to ss
    }

    /** O2: the key is its 32-byte seed (`keyRef`), in software. */
    fun sigGenerate(): Triple<ByteArray, ByteArray, String> {
      val pk = ByteArray(SIGN_PUBLIC_KEY_BYTES)
      val seed = ByteArray(SIGN_SEED_BYTES)
      if (!AwsLcNative.sigGenerate(pk, seed)) throw PqFailure("keygen failed")
      return Triple(pk, seed, "software")
    }

    fun sigSign(keyRef: ByteArray, message: ByteArray, context: ByteArray): ByteArray {
      PqChecks.checkContext(context, CONTEXT_MAX_BYTES)
      PqChecks.check("seed", keyRef, SIGN_SEED_BYTES)
      val sig = ByteArray(SIGNATURE_BYTES)
      if (!AwsLcNative.sigSign(keyRef, message, context, sig)) throw PqFailure("signing failed")
      return sig
    }

    /** A malformed key, signature or context answers `false`; it never throws. */
    fun sigVerify(pk: ByteArray, message: ByteArray, signature: ByteArray, context: ByteArray): Boolean {
      if (pk.size != SIGN_PUBLIC_KEY_BYTES || signature.size != SIGNATURE_BYTES || context.size > CONTEXT_MAX_BYTES) {
        return false
      }
      return try {
        AwsLcNative.sigVerify(pk, message, context, signature)
      } catch (_: Throwable) {
        false
      }
    }
  }

  // ── the decapsulation-key table (the secret never crosses the bridge) ──────

  private val lock = Any()
  private val keys = LinkedHashMap<String, Long>()

  val liveKeys: Int
    get() = synchronized(lock) { keys.size }

  /** Takes ownership of a native key; the oldest is evicted (and freed) past capacity. */
  internal fun adopt(key: Long): String {
    val handle = UUID.randomUUID().toString()
    val evicted = ArrayList<Long>()
    synchronized(lock) {
      keys[handle] = key
      while (keys.size > TABLE_CAPACITY) {
        val oldest = keys.keys.first()
        keys.remove(oldest)?.let { evicted.add(it) }
      }
    }
    evicted.forEach { AwsLcNative.kemFree(it) }
    return handle
  }

  private fun take(handle: String): Long =
    synchronized(lock) { keys.remove(handle) } ?: throw PqFailure("unknown decapsulation key")

  fun kemKeygen(): Pair<ByteArray, String> {
    val ek = ByteArray(KEM_PUBLIC_KEY_BYTES)
    val key = AwsLcNative.kemKeygen(ek)
    if (key == 0L) throw PqFailure("keygen failed")
    return ek to adopt(key)
  }

  /** Wrong-length `ct` is refused BEFORE the key is taken, so it is not consumed. */
  fun kemDecaps(handle: String, ct: ByteArray): ByteArray {
    PqChecks.check("ct", ct, KEM_CIPHERTEXT_BYTES)
    val key = take(handle)
    try {
      val ss = ByteArray(KEM_SHARED_SECRET_BYTES)
      if (!AwsLcNative.kemDecaps(key, ct, ss)) throw PqFailure("decapsulation failed")
      return ss
    } finally {
      AwsLcNative.kemFree(key)
    }
  }
}
