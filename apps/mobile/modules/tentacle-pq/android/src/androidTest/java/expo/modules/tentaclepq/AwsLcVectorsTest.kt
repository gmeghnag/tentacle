// The Android aws-lc backend against the SAME vectors as Bun and `swift test`
// (docs/feat/pq-native-android.md, Tests 3), on the emulator:
// `./gradlew :tentacle-pq:connectedDebugAndroidTest`. The vectors are read in
// place from `packages/transport/test/vectors` (androidTest assets). It also
// writes `pq-crosscheck-awslc-android-v1.json` into the test app's files dir,
// which the gate pulls with `adb` (Bun then reads it, `pq-crosscheck.test.ts`).

package expo.modules.tentaclepq

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class AwsLcVectorsTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()

  private fun vectors(name: String): JSONObject =
    JSONObject(instrumentation.context.assets.open("$name.json").bufferedReader().use { it.readText() })

  private fun rows(name: String, group: String): List<JSONObject> {
    val array: JSONArray = vectors(name).getJSONArray(group)
    return (0 until array.length()).map { array.getJSONObject(it) }
  }

  private fun bytes(hex: String): ByteArray = ByteArray(hex.length / 2) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

  private fun hex(b: ByteArray): String = b.joinToString("") { "%02X".format(it.toInt() and 0xFF) }

  private fun refusal(body: () -> Unit): String {
    try {
      body()
    } catch (failure: PqFailure) {
      return failure.message
    }
    fail("expected a PqFailure")
    return ""
  }

  /** A known seed into a core's table (the debug-only route). */
  private fun importSeed(core: AwsLcCore, seed: ByteArray): Pair<ByteArray, String> {
    val ek = ByteArray(AwsLcCore.KEM_PUBLIC_KEY_BYTES)
    val key = AwsLcTestNative.kemFromSeed(seed, ek)
    assertNotEquals("from_seed failed", 0L, key)
    return ek to core.adopt(key)
  }

  // ── ML-KEM-768 (FIPS 203) ──────────────────────────────────────────────────

  @Test fun kemAcvpKeyGenDerivesEveryEkAndDk() {
    val table = rows("mlkem768-acvp", "keyGen")
    assertEquals(25, table.size)
    for (row in table) {
      val ek = ByteArray(AwsLcCore.KEM_PUBLIC_KEY_BYTES)
      val key = AwsLcTestNative.kemFromSeed(bytes(row.getString("d") + row.getString("z")), ek)
      assertNotEquals(0L, key)
      val dk = ByteArray(AwsLcCore.KEM_SECRET_KEY_BYTES)
      assertTrue(AwsLcTestNative.kemDk(key, dk))
      AwsLcNative.kemFree(key)
      assertEquals("keyGen ek tcId ${row.get("tcId")}", row.getString("ek"), hex(ek))
      assertEquals("keyGen dk tcId ${row.get("tcId")}", row.getString("dk"), hex(dk))
    }
  }

  @Test fun kemAcvpDecapsulationRows() {
    val core = AwsLcCore()
    val table = rows("mlkem768-acvp", "decapsulation")
    assertEquals(10, table.size)
    for (row in table) {
      val key = AwsLcTestNative.kemFromDk(bytes(row.getString("dk")))
      assertNotEquals(0L, key)
      val handle = core.adopt(key)
      assertEquals("decaps tcId ${row.get("tcId")}", row.getString("k"), hex(core.kemDecaps(handle, bytes(row.getString("c")))))
    }
    assertEquals(0, core.liveKeys)
  }

  @Test fun kemEncapsulationKeyCheckRows() {
    val table = rows("mlkem768-acvp", "encapsulationKeyCheck")
    assertEquals(10, table.size)
    for (row in table) {
      val ek = bytes(row.getString("ek"))
      val passed = row.getBoolean("testPassed")
      if (passed) {
        AwsLcCore.kemEncaps(ek)
      } else {
        assertEquals("tcId ${row.get("tcId")}", "ek failed the FIPS 203 encapsulation-key check", refusal { AwsLcCore.kemEncaps(ek) })
      }
      assertEquals(passed, PqChecks.encapsulationKeyIsReduced(ek))
    }
  }

  @Test fun kemDecapsulatesBunsAndCryptoKitsFixtures() {
    val core = AwsLcCore()
    for (name in listOf("pq-crosscheck-v1", "pq-crosscheck-cryptokit-v1")) {
      val kem = vectors(name).getJSONArray("kem")
      for (i in 0 until kem.length()) {
        val row = kem.getJSONObject(i)
        val (ek, handle) = importSeed(core, bytes(row.getString("seed")))
        if (row.has("ek")) assertEquals("$name kem[$i] ek", row.getString("ek"), hex(ek))
        // kem[2] of Bun's fixture is the implicit-rejection row: a foreign ct → J(z ‖ c).
        assertEquals("$name kem[$i] ss", row.getString("ss"), hex(core.kemDecaps(handle, bytes(row.getString("ct")))))
      }
    }
    assertEquals(0, core.liveKeys)
  }

  @Test fun kemRoundTripAndOneShot() {
    val core = AwsLcCore()
    val (ek, handle) = core.kemKeygen()
    val (ct, ss) = AwsLcCore.kemEncaps(ek)
    assertArrayEquals(ss, core.kemDecaps(handle, ct))
    assertEquals("unknown decapsulation key", refusal { core.kemDecaps(handle, ct) })
    assertEquals("unknown decapsulation key", refusal { core.kemDecaps("nope", ct) })
  }

  @Test fun kemTableEvictsTheOldestAt33() {
    val core = AwsLcCore()
    val handles = (0 until 33).map { core.kemKeygen().second }
    assertEquals(32, core.liveKeys)
    val ct = ByteArray(AwsLcCore.KEM_CIPHERTEXT_BYTES)
    assertEquals("unknown decapsulation key", refusal { core.kemDecaps(handles[0], ct) })
    core.kemDecaps(handles[32], ct) // a valid-length ct decapsulates (implicit rejection)
    assertEquals(31, core.liveKeys)
  }

  @Test fun kemLengthsAreChecked() {
    val core = AwsLcCore()
    val (_, handle) = core.kemKeygen()
    assertEquals("ct must be 1088 bytes", refusal { core.kemDecaps(handle, ByteArray(1087)) })
    assertEquals(1, core.liveKeys) // a wrong-length ct does not consume the key
    assertEquals("ek must be 1184 bytes", refusal { AwsLcCore.kemEncaps(ByteArray(1183)) })
  }

  // ── ML-DSA-65 (FIPS 204) ───────────────────────────────────────────────────

  @Test fun mldsaAcvpKeyGenDerivesEveryPk() {
    val table = rows("mldsa65-acvp", "keyGen")
    assertEquals(25, table.size)
    for (row in table) {
      val pk = ByteArray(AwsLcCore.SIGN_PUBLIC_KEY_BYTES)
      assertTrue(AwsLcTestNative.sigPkFromSeed(bytes(row.getString("seed")), pk))
      assertEquals("keyGen tcId ${row.get("tcId")}", row.getString("pk"), hex(pk))
    }
  }

  @Test fun mldsaAcvpSigVerRows() {
    val table = rows("mldsa65-acvp", "sigVer")
    assertEquals(15, table.size)
    for (row in table) {
      val ok = AwsLcCore.sigVerify(
        bytes(row.getString("pk")),
        bytes(row.getString("message")),
        bytes(row.getString("signature")),
        bytes(row.getString("context")),
      )
      assertEquals("sigVer tcId ${row.get("tcId")}", row.getBoolean("testPassed"), ok)
    }
  }

  @Test fun mldsaVerifiesBunsAndCryptoKitsSignaturesWithTheirContextOnly() {
    for (name in listOf("pq-crosscheck-v1", "pq-crosscheck-cryptokit-v1")) {
      val row = vectors(name).getJSONObject("mldsa")
      val pk = bytes(row.getString("pk"))
      val msg = bytes(row.getString("msg"))
      val sig = bytes(row.getString("sig"))
      val ctx = row.getString("ctx").toByteArray(Charsets.UTF_8)
      assertTrue("$name with ctx", AwsLcCore.sigVerify(pk, msg, sig, ctx))
      assertFalse("$name empty ctx", AwsLcCore.sigVerify(pk, msg, sig, ByteArray(0)))
      val flipped = ctx.copyOf().also { it[0] = (it[0].toInt() xor 1).toByte() }
      assertFalse("$name flipped ctx", AwsLcCore.sigVerify(pk, msg, sig, flipped))
      assertFalse("$name 256-B ctx", AwsLcCore.sigVerify(pk, msg, sig, ByteArray(256)))
    }
  }

  @Test fun mldsaSignsWithTheContextAndStoresTheSeed() {
    val (pk, seed, store) = AwsLcCore.sigGenerate()
    assertEquals("software", store)
    assertEquals(32, seed.size)
    val derived = ByteArray(AwsLcCore.SIGN_PUBLIC_KEY_BYTES)
    assertTrue(AwsLcTestNative.sigPkFromSeed(seed, derived))
    assertArrayEquals(pk, derived)
    val msg = "tentacle".toByteArray()
    val ctx = "tentacle-e2e/4 initiator".toByteArray()
    val sig = AwsLcCore.sigSign(seed, msg, ctx)
    assertTrue(AwsLcCore.sigVerify(pk, msg, sig, ctx))
    assertFalse(AwsLcCore.sigVerify(pk, msg, sig, "tentacle-e2e/4 responder".toByteArray()))
    assertFalse(AwsLcCore.sigVerify(pk, msg, sig, ByteArray(0)))
  }

  @Test fun mldsaRefusals() {
    assertEquals("context must be at most 255 bytes", refusal { AwsLcCore.sigSign(ByteArray(32), ByteArray(1), ByteArray(256)) })
    assertEquals("seed must be 32 bytes", refusal { AwsLcCore.sigSign(ByteArray(31), ByteArray(1), ByteArray(0)) })
    assertFalse(AwsLcCore.sigVerify(ByteArray(1951), ByteArray(1), ByteArray(3309), ByteArray(0)))
    assertFalse(AwsLcCore.sigVerify(ByteArray(1952), ByteArray(1), ByteArray(3308), ByteArray(0)))
  }

  // ── the reverse cross-check fixture (Bun reads it, pq-crosscheck.test.ts) ──

  @Test fun writesTheAndroidCrossCheckFixture() {
    val bun = vectors("pq-crosscheck-v1")
    val bunKem = bun.getJSONArray("kem").getJSONObject(0)
    val bunSig = bun.getJSONObject("mldsa")
    val (ct, ss) = AwsLcCore.kemEncaps(bytes(bunKem.getString("ek")))
    val seed = bytes(bunSig.getString("seed"))
    val pk = ByteArray(AwsLcCore.SIGN_PUBLIC_KEY_BYTES)
    assertTrue(AwsLcTestNative.sigPkFromSeed(seed, pk))
    val msg = bytes(bunSig.getString("msg"))
    val ctx = bunSig.getString("ctx")
    val sig = AwsLcCore.sigSign(seed, msg, ctx.toByteArray(Charsets.UTF_8))
    val out = JSONObject()
      .put("note", "aws-lc v5.15.0 on the Android emulator (arm64-v8a, AwsLcVectorsTest) produced every random byte here; `pq-crosscheck.test.ts` reads it back on Bun.")
      .put(
        "kem",
        JSONArray().put(
          JSONObject()
            .put("note", "aws-lc's encapsulation to Bun's kem[0].ek")
            .put("seed", bunKem.getString("seed"))
            .put("ek", bunKem.getString("ek"))
            .put("ct", hex(ct))
            .put("ss", hex(ss)),
        ),
      )
      .put(
        "mldsa",
        JSONObject()
          .put("seed", bunSig.getString("seed"))
          .put("pk", hex(pk))
          .put("msg", bunSig.getString("msg"))
          .put("ctx", ctx)
          .put("sig", hex(sig)),
      )
    val file = File(instrumentation.targetContext.filesDir, "pq-crosscheck-awslc-android-v1.json")
    file.writeText(out.toString(2) + "\n")
    assertTrue(file.length() > 0)
  }
}
