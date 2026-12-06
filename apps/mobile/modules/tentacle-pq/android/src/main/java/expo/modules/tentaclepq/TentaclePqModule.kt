// The `tentacle-pq` Expo module on Android (docs/feat/pq-native-android.md):
// wiring only, the twin of `ios/TentaclePqModule.swift`. Every rule lives in
// `AwsLcCore.kt` / `PqChecks.kt`, tested on the emulator (`src/androidTest`).
//
// - Android has ONE backend, aws-lc (statically linked): `cryptoKit` false,
//   `awsLc` true where the `.so` loaded (arm64-v8a, x86_64), `backendOverride`
//   always null (A7).
// - Every function takes a leading `backend`: "aws-lc" is served, "cryptokit"
//   refuses `cryptokit unavailable`, anything else `unknown backend`.
// - The ML-KEM decapsulation key NEVER crosses the bridge: `kemKeygen` answers
//   `ek` and an opaque handle into the table.
// - Bytes cross as base64 strings; a refusal's message is `tentacle-pq: <literal>`.

package expo.modules.tentaclepq

import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal class PqBridgeException(refusal: String) :
  CodedException("TentaclePqException", "tentacle-pq: $refusal", null)

private fun decoded(field: String, value: String): ByteArray =
  try {
    Base64.decode(value, Base64.NO_WRAP)
  } catch (_: IllegalArgumentException) {
    throw PqBridgeException("$field must be base64")
  }

private fun encoded(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

/** `PqFailure` → the bridge's exception; anything else is a generic refusal (its text is not ours). */
private fun <T> bridged(body: () -> T): T =
  try {
    body()
  } catch (failure: PqFailure) {
    throw PqBridgeException(failure.message)
  } catch (exception: PqBridgeException) {
    throw exception
  } catch (_: Throwable) {
    throw PqBridgeException("native call failed")
  }

/** Only "aws-lc" is served on Android. */
private fun requireAwsLc(backend: String) {
  when (backend) {
    "aws-lc" -> Unit
    "cryptokit" -> throw PqBridgeException("cryptokit unavailable")
    else -> throw PqBridgeException("unknown backend")
  }
}

class TentaclePqModule : Module() {
  /** One aws-lc table per process. */
  private val core by lazy { AwsLcCore() }

  override fun definition() = ModuleDefinition {
    Name("TentaclePq")

    Constant("cryptoKit") { false }
    Constant("awsLc") { AwsLcNative.loaded }
    Constant<String?>("backendOverride") { null }

    AsyncFunction("kemKeygen") { backend: String ->
      requireAwsLc(backend)
      val (ek, handle) = bridged { core.kemKeygen() }
      mapOf("ek" to encoded(ek), "handle" to handle)
    }

    AsyncFunction("kemEncaps") { backend: String, ek: String ->
      requireAwsLc(backend)
      val key = decoded("ek", ek)
      val (ct, ss) = bridged { AwsLcCore.kemEncaps(key) }
      mapOf("ct" to encoded(ct), "ss" to encoded(ss))
    }

    AsyncFunction("kemDecaps") { backend: String, handle: String, ct: String ->
      requireAwsLc(backend)
      val cipherText = decoded("ct", ct)
      encoded(bridged { core.kemDecaps(handle, cipherText) })
    }

    // `preferSecureEnclave` is an iOS notion: Android has no hardware ML-DSA (A6).
    AsyncFunction("sigGenerate") { backend: String, _: Boolean ->
      requireAwsLc(backend)
      val (pk, keyRef, keyStore) = bridged { AwsLcCore.sigGenerate() }
      mapOf("pk" to encoded(pk), "keyRef" to encoded(keyRef), "keyStore" to keyStore)
    }

    AsyncFunction("sigSign") { backend: String, keyRef: String, keyStore: String, message: String, context: String ->
      requireAwsLc(backend)
      val ref = decoded("keyRef", keyRef)
      val msg = decoded("message", message)
      val ctx = decoded("context", context)
      if (keyStore != "software") throw PqBridgeException("unknown key store")
      encoded(bridged { AwsLcCore.sigSign(ref, msg, ctx) })
    }

    AsyncFunction("sigVerify") { backend: String, pk: String, message: String, signature: String, context: String ->
      requireAwsLc(backend)
      val key = decoded("pk", pk)
      val msg = decoded("message", message)
      val sig = decoded("signature", signature)
      val ctx = decoded("context", context)
      AwsLcCore.sigVerify(key, msg, sig, ctx)
    }
  }
}
