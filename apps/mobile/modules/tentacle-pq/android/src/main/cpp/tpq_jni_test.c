// TESTS ONLY (O4 parity, docs/feat/pq-native-android.md): the known-seed and
// raw-`dk` routes the ACVP rows and cross-check fixtures need, bound to
// `AwsLcTestNative` (src/androidTest). CMakeLists.txt compiles this file only
// with -DTPQ_TEST_JNI=ON, which only the debug build type passes, so a Release
// `.so` neither exports nor contains a from_seed entry (the gate checks it).
#include <jni.h>
#include <stdint.h>

#include "tpq_awslc.h"

#define TPQ_TEST_JNI(name) Java_expo_modules_tentaclepq_AwsLcTestNative_##name

static int len_is(JNIEnv *env, jbyteArray a, jsize want) {
  return a != NULL && (*env)->GetArrayLength(env, a) == want;
}

JNIEXPORT jlong JNICALL TPQ_TEST_JNI(kemFromSeed)(JNIEnv *env, jclass cls, jbyteArray seed,
                                                  jbyteArray ek) {
  (void)cls;
  if (!len_is(env, seed, TPQ_MLKEM768_SEED_BYTES) || !len_is(env, ek, TPQ_MLKEM768_EK_BYTES)) return 0;
  uint8_t s[TPQ_MLKEM768_SEED_BYTES];
  uint8_t e[TPQ_MLKEM768_EK_BYTES];
  (*env)->GetByteArrayRegion(env, seed, 0, TPQ_MLKEM768_SEED_BYTES, (jbyte *)s);
  tpq_kem_key *key = tpq_mlkem768_from_seed(s, e);
  if (key != NULL) (*env)->SetByteArrayRegion(env, ek, 0, TPQ_MLKEM768_EK_BYTES, (const jbyte *)e);
  return (jlong)(intptr_t)key;
}

JNIEXPORT jlong JNICALL TPQ_TEST_JNI(kemFromDk)(JNIEnv *env, jclass cls, jbyteArray dk) {
  (void)cls;
  if (!len_is(env, dk, TPQ_MLKEM768_DK_BYTES)) return 0;
  uint8_t d[TPQ_MLKEM768_DK_BYTES];
  (*env)->GetByteArrayRegion(env, dk, 0, TPQ_MLKEM768_DK_BYTES, (jbyte *)d);
  return (jlong)(intptr_t)tpq_mlkem768_from_dk(d);
}

JNIEXPORT jboolean JNICALL TPQ_TEST_JNI(kemDk)(JNIEnv *env, jclass cls, jlong key, jbyteArray dk) {
  (void)cls;
  if (key == 0 || !len_is(env, dk, TPQ_MLKEM768_DK_BYTES)) return JNI_FALSE;
  uint8_t d[TPQ_MLKEM768_DK_BYTES];
  if (tpq_mlkem768_dk((const tpq_kem_key *)(intptr_t)key, d) != 1) return JNI_FALSE;
  (*env)->SetByteArrayRegion(env, dk, 0, TPQ_MLKEM768_DK_BYTES, (const jbyte *)d);
  return JNI_TRUE;
}

JNIEXPORT jboolean JNICALL TPQ_TEST_JNI(sigPkFromSeed)(JNIEnv *env, jclass cls, jbyteArray seed,
                                                       jbyteArray pk) {
  (void)cls;
  if (!len_is(env, seed, TPQ_MLDSA65_SEED_BYTES) || !len_is(env, pk, TPQ_MLDSA65_PK_BYTES))
    return JNI_FALSE;
  uint8_t s[TPQ_MLDSA65_SEED_BYTES];
  uint8_t p[TPQ_MLDSA65_PK_BYTES];
  (*env)->GetByteArrayRegion(env, seed, 0, TPQ_MLDSA65_SEED_BYTES, (jbyte *)s);
  if (tpq_mldsa65_pk_from_seed(s, p) != 1) return JNI_FALSE;
  (*env)->SetByteArrayRegion(env, pk, 0, TPQ_MLDSA65_PK_BYTES, (const jbyte *)p);
  return JNI_TRUE;
}
