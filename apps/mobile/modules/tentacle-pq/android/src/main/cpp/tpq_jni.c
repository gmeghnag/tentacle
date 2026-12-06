// JNI glue between `AwsLcNative` (Kotlin) and the shared shim `tpq_awslc.c`
// (docs/feat/pq-native-android.md, A2: one shim, two bindings). Every length is
// checked here BEFORE any shim call (the shim's buffers are fixed-size); a wrong
// length answers 0 / false. Inputs are copied out of the Java arrays and secret
// copies are wiped before return. No seed route: that is `tpq_jni_test.c`,
// compiled into debug builds only (O4 parity).
#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "tpq_awslc.h"

#define TPQ_JNI(name) Java_expo_modules_tentaclepq_AwsLcNative_##name

static void tpq_wipe(void *p, size_t n) {
  volatile uint8_t *b = (volatile uint8_t *)p;
  while (n--) *b++ = 0;
}

static int tpq_len_is(JNIEnv *env, jbyteArray a, jsize want) {
  return a != NULL && (*env)->GetArrayLength(env, a) == want;
}

// A variable-length input copied to the heap (NULL + 0 for an empty array).
static uint8_t *tpq_copy(JNIEnv *env, jbyteArray a, size_t *len, int *ok) {
  *ok = 0;
  *len = 0;
  if (a == NULL) return NULL;
  jsize n = (*env)->GetArrayLength(env, a);
  if (n == 0) {
    *ok = 1;
    return NULL;
  }
  uint8_t *buf = malloc((size_t)n);
  if (buf == NULL) return NULL;
  (*env)->GetByteArrayRegion(env, a, 0, n, (jbyte *)buf);
  *len = (size_t)n;
  *ok = 1;
  return buf;
}

JNIEXPORT jlong JNICALL TPQ_JNI(kemKeygen)(JNIEnv *env, jclass cls, jbyteArray ek) {
  (void)cls;
  if (!tpq_len_is(env, ek, TPQ_MLKEM768_EK_BYTES)) return 0;
  uint8_t out[TPQ_MLKEM768_EK_BYTES];
  tpq_kem_key *key = tpq_mlkem768_keygen(out);
  if (key == NULL) return 0;
  (*env)->SetByteArrayRegion(env, ek, 0, TPQ_MLKEM768_EK_BYTES, (const jbyte *)out);
  return (jlong)(intptr_t)key;
}

JNIEXPORT jboolean JNICALL TPQ_JNI(kemDecaps)(JNIEnv *env, jclass cls, jlong key, jbyteArray ct,
                                              jbyteArray ss) {
  (void)cls;
  if (key == 0 || !tpq_len_is(env, ct, TPQ_MLKEM768_CT_BYTES) ||
      !tpq_len_is(env, ss, TPQ_MLKEM768_SS_BYTES))
    return JNI_FALSE;
  uint8_t c[TPQ_MLKEM768_CT_BYTES];
  uint8_t s[TPQ_MLKEM768_SS_BYTES];
  (*env)->GetByteArrayRegion(env, ct, 0, TPQ_MLKEM768_CT_BYTES, (jbyte *)c);
  int ok = tpq_mlkem768_decaps((const tpq_kem_key *)(intptr_t)key, c, s);
  if (ok == 1) (*env)->SetByteArrayRegion(env, ss, 0, TPQ_MLKEM768_SS_BYTES, (const jbyte *)s);
  tpq_wipe(s, sizeof s);
  return ok == 1 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT void JNICALL TPQ_JNI(kemFree)(JNIEnv *env, jclass cls, jlong key) {
  (void)env;
  (void)cls;
  if (key != 0) tpq_mlkem768_free((tpq_kem_key *)(intptr_t)key);
}

JNIEXPORT jboolean JNICALL TPQ_JNI(kemEncaps)(JNIEnv *env, jclass cls, jbyteArray ek,
                                              jbyteArray ct, jbyteArray ss) {
  (void)cls;
  if (!tpq_len_is(env, ek, TPQ_MLKEM768_EK_BYTES) || !tpq_len_is(env, ct, TPQ_MLKEM768_CT_BYTES) ||
      !tpq_len_is(env, ss, TPQ_MLKEM768_SS_BYTES))
    return JNI_FALSE;
  uint8_t e[TPQ_MLKEM768_EK_BYTES];
  uint8_t c[TPQ_MLKEM768_CT_BYTES];
  uint8_t s[TPQ_MLKEM768_SS_BYTES];
  (*env)->GetByteArrayRegion(env, ek, 0, TPQ_MLKEM768_EK_BYTES, (jbyte *)e);
  int ok = tpq_mlkem768_encaps(e, c, s);
  if (ok == 1) {
    (*env)->SetByteArrayRegion(env, ct, 0, TPQ_MLKEM768_CT_BYTES, (const jbyte *)c);
    (*env)->SetByteArrayRegion(env, ss, 0, TPQ_MLKEM768_SS_BYTES, (const jbyte *)s);
  }
  tpq_wipe(s, sizeof s);
  return ok == 1 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL TPQ_JNI(sigGenerate)(JNIEnv *env, jclass cls, jbyteArray pk,
                                                jbyteArray seed) {
  (void)cls;
  if (!tpq_len_is(env, pk, TPQ_MLDSA65_PK_BYTES) || !tpq_len_is(env, seed, TPQ_MLDSA65_SEED_BYTES))
    return JNI_FALSE;
  uint8_t p[TPQ_MLDSA65_PK_BYTES];
  uint8_t s[TPQ_MLDSA65_SEED_BYTES];
  int ok = tpq_mldsa65_generate(p, s);
  if (ok == 1) {
    (*env)->SetByteArrayRegion(env, pk, 0, TPQ_MLDSA65_PK_BYTES, (const jbyte *)p);
    (*env)->SetByteArrayRegion(env, seed, 0, TPQ_MLDSA65_SEED_BYTES, (const jbyte *)s);
  }
  tpq_wipe(s, sizeof s);
  return ok == 1 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL TPQ_JNI(sigSign)(JNIEnv *env, jclass cls, jbyteArray seed,
                                            jbyteArray msg, jbyteArray ctx, jbyteArray sig) {
  (void)cls;
  if (!tpq_len_is(env, seed, TPQ_MLDSA65_SEED_BYTES) || !tpq_len_is(env, sig, TPQ_MLDSA65_SIG_BYTES) ||
      msg == NULL || ctx == NULL || (*env)->GetArrayLength(env, ctx) > 255)
    return JNI_FALSE;
  uint8_t s[TPQ_MLDSA65_SEED_BYTES];
  uint8_t out[TPQ_MLDSA65_SIG_BYTES];
  size_t msg_len = 0, ctx_len = 0;
  int msg_ok = 0, ctx_ok = 0, ok = 0;
  uint8_t *m = tpq_copy(env, msg, &msg_len, &msg_ok);
  uint8_t *c = tpq_copy(env, ctx, &ctx_len, &ctx_ok);
  if (msg_ok && ctx_ok) {
    (*env)->GetByteArrayRegion(env, seed, 0, TPQ_MLDSA65_SEED_BYTES, (jbyte *)s);
    ok = tpq_mldsa65_sign(s, m, msg_len, c, ctx_len, out);
    tpq_wipe(s, sizeof s);
    if (ok == 1) (*env)->SetByteArrayRegion(env, sig, 0, TPQ_MLDSA65_SIG_BYTES, (const jbyte *)out);
  }
  free(m);
  free(c);
  return ok == 1 ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jboolean JNICALL TPQ_JNI(sigVerify)(JNIEnv *env, jclass cls, jbyteArray pk,
                                              jbyteArray msg, jbyteArray ctx, jbyteArray sig) {
  (void)cls;
  if (!tpq_len_is(env, pk, TPQ_MLDSA65_PK_BYTES) || !tpq_len_is(env, sig, TPQ_MLDSA65_SIG_BYTES) ||
      msg == NULL || ctx == NULL || (*env)->GetArrayLength(env, ctx) > 255)
    return JNI_FALSE;
  uint8_t p[TPQ_MLDSA65_PK_BYTES];
  uint8_t g[TPQ_MLDSA65_SIG_BYTES];
  size_t msg_len = 0, ctx_len = 0;
  int msg_ok = 0, ctx_ok = 0, ok = 0;
  uint8_t *m = tpq_copy(env, msg, &msg_len, &msg_ok);
  uint8_t *c = tpq_copy(env, ctx, &ctx_len, &ctx_ok);
  if (msg_ok && ctx_ok) {
    (*env)->GetByteArrayRegion(env, pk, 0, TPQ_MLDSA65_PK_BYTES, (jbyte *)p);
    (*env)->GetByteArrayRegion(env, sig, 0, TPQ_MLDSA65_SIG_BYTES, (jbyte *)g);
    ok = tpq_mldsa65_verify(p, m, msg_len, c, ctx_len, g);
  }
  free(m);
  free(c);
  return ok == 1 ? JNI_TRUE : JNI_FALSE;
}
