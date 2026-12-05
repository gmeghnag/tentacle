// The aws-lc shim (docs/feat/pq-ios-awslc.md): the STABLE EVP API only, except
// `tpq_mlkem768_from_seed`, the tests-only seed route (O4). Every exit clears
// aws-lc's error queue; every output length is re-checked.
#include "tpq_awslc.h"

#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/experimental/kem_deterministic_api.h>
#include <openssl/nid.h>

static const uint8_t kEmpty[1] = {0};

static const uint8_t *nonnull(const uint8_t *p) { return p == NULL ? kEmpty : p; }

static int kem_ek(const EVP_PKEY *key, uint8_t ek[TPQ_MLKEM768_EK_BYTES]) {
  size_t n = TPQ_MLKEM768_EK_BYTES;
  return EVP_PKEY_get_raw_public_key(key, ek, &n) == 1 && n == TPQ_MLKEM768_EK_BYTES;
}

static EVP_PKEY_CTX *kem_ctx(void) {
  EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(EVP_PKEY_KEM, NULL);
  if (ctx != NULL && EVP_PKEY_CTX_kem_set_params(ctx, NID_MLKEM768) == 1) return ctx;
  EVP_PKEY_CTX_free(ctx);
  return NULL;
}

tpq_kem_key *tpq_mlkem768_keygen(uint8_t ek[TPQ_MLKEM768_EK_BYTES]) {
  EVP_PKEY *key = NULL;
  EVP_PKEY_CTX *ctx = kem_ctx();
  int ok = ctx != NULL && EVP_PKEY_keygen_init(ctx) == 1 && EVP_PKEY_keygen(ctx, &key) == 1 &&
           kem_ek(key, ek);
  EVP_PKEY_CTX_free(ctx);
  if (!ok) {
    EVP_PKEY_free(key);
    key = NULL;
  }
  ERR_clear_error();
  return (tpq_kem_key *)key;
}

tpq_kem_key *tpq_mlkem768_from_seed(const uint8_t seed[TPQ_MLKEM768_SEED_BYTES],
                                    uint8_t ek[TPQ_MLKEM768_EK_BYTES]) {
  EVP_PKEY *key = NULL;
  size_t seed_len = TPQ_MLKEM768_SEED_BYTES;
  EVP_PKEY_CTX *ctx = kem_ctx();
  int ok = ctx != NULL && EVP_PKEY_keygen_init(ctx) == 1 &&
           EVP_PKEY_keygen_deterministic(ctx, &key, seed, &seed_len) == 1 && kem_ek(key, ek);
  EVP_PKEY_CTX_free(ctx);
  if (!ok) {
    EVP_PKEY_free(key);
    key = NULL;
  }
  ERR_clear_error();
  return (tpq_kem_key *)key;
}

tpq_kem_key *tpq_mlkem768_from_dk(const uint8_t dk[TPQ_MLKEM768_DK_BYTES]) {
  EVP_PKEY *key = EVP_PKEY_kem_new_raw_secret_key(NID_MLKEM768, dk, TPQ_MLKEM768_DK_BYTES);
  ERR_clear_error();
  return (tpq_kem_key *)key;
}

int tpq_mlkem768_dk(const tpq_kem_key *key, uint8_t dk[TPQ_MLKEM768_DK_BYTES]) {
  size_t n = TPQ_MLKEM768_DK_BYTES;
  int ok = key != NULL &&
           EVP_PKEY_get_raw_private_key((const EVP_PKEY *)key, dk, &n) == 1 &&
           n == TPQ_MLKEM768_DK_BYTES;
  ERR_clear_error();
  return ok;
}

int tpq_mlkem768_decaps(const tpq_kem_key *key, const uint8_t ct[TPQ_MLKEM768_CT_BYTES],
                        uint8_t ss[TPQ_MLKEM768_SS_BYTES]) {
  size_t n = TPQ_MLKEM768_SS_BYTES;
  EVP_PKEY_CTX *ctx = key == NULL ? NULL : EVP_PKEY_CTX_new((EVP_PKEY *)key, NULL);
  int ok = ctx != NULL && EVP_PKEY_decapsulate(ctx, ss, &n, ct, TPQ_MLKEM768_CT_BYTES) == 1 &&
           n == TPQ_MLKEM768_SS_BYTES;
  EVP_PKEY_CTX_free(ctx);
  ERR_clear_error();
  return ok;
}

void tpq_mlkem768_free(tpq_kem_key *key) { EVP_PKEY_free((EVP_PKEY *)key); }

int tpq_mlkem768_encaps(const uint8_t ek[TPQ_MLKEM768_EK_BYTES],
                        uint8_t ct[TPQ_MLKEM768_CT_BYTES], uint8_t ss[TPQ_MLKEM768_SS_BYTES]) {
  size_t ct_len = TPQ_MLKEM768_CT_BYTES;
  size_t ss_len = TPQ_MLKEM768_SS_BYTES;
  EVP_PKEY *pub = EVP_PKEY_kem_new_raw_public_key(NID_MLKEM768, ek, TPQ_MLKEM768_EK_BYTES);
  EVP_PKEY_CTX *ctx = pub == NULL ? NULL : EVP_PKEY_CTX_new(pub, NULL);
  int ok = ctx != NULL && EVP_PKEY_encapsulate(ctx, ct, &ct_len, ss, &ss_len) == 1 &&
           ct_len == TPQ_MLKEM768_CT_BYTES && ss_len == TPQ_MLKEM768_SS_BYTES;
  EVP_PKEY_CTX_free(ctx);
  EVP_PKEY_free(pub);
  ERR_clear_error();
  return ok;
}

static int dsa_pk(const EVP_PKEY *key, uint8_t pk[TPQ_MLDSA65_PK_BYTES]) {
  size_t n = TPQ_MLDSA65_PK_BYTES;
  return EVP_PKEY_get_raw_public_key(key, pk, &n) == 1 && n == TPQ_MLDSA65_PK_BYTES;
}

int tpq_mldsa65_generate(uint8_t pk[TPQ_MLDSA65_PK_BYTES], uint8_t seed[TPQ_MLDSA65_SEED_BYTES]) {
  EVP_PKEY *key = NULL;
  size_t n = TPQ_MLDSA65_SEED_BYTES;
  EVP_PKEY_CTX *ctx = EVP_PKEY_CTX_new_id(EVP_PKEY_PQDSA, NULL);
  int ok = ctx != NULL && EVP_PKEY_CTX_pqdsa_set_params(ctx, NID_MLDSA65) == 1 &&
           EVP_PKEY_keygen_init(ctx) == 1 && EVP_PKEY_keygen(ctx, &key) == 1 &&
           dsa_pk(key, pk) && EVP_PKEY_get_private_seed(key, seed, &n) == 1 &&
           n == TPQ_MLDSA65_SEED_BYTES;
  EVP_PKEY_CTX_free(ctx);
  EVP_PKEY_free(key);
  ERR_clear_error();
  return ok;
}

int tpq_mldsa65_pk_from_seed(const uint8_t seed[TPQ_MLDSA65_SEED_BYTES],
                             uint8_t pk[TPQ_MLDSA65_PK_BYTES]) {
  EVP_PKEY *key = EVP_PKEY_pqdsa_new_raw_private_key(NID_MLDSA65, seed, TPQ_MLDSA65_SEED_BYTES);
  int ok = key != NULL && dsa_pk(key, pk);
  EVP_PKEY_free(key);
  ERR_clear_error();
  return ok;
}

int tpq_mldsa65_sign(const uint8_t seed[TPQ_MLDSA65_SEED_BYTES], const uint8_t *msg,
                     size_t msg_len, const uint8_t *ctx, size_t ctx_len,
                     uint8_t sig[TPQ_MLDSA65_SIG_BYTES]) {
  size_t n = TPQ_MLDSA65_SIG_BYTES;
  EVP_PKEY_CTX *pctx = NULL;
  EVP_PKEY *key = EVP_PKEY_pqdsa_new_raw_private_key(NID_MLDSA65, seed, TPQ_MLDSA65_SEED_BYTES);
  EVP_MD_CTX *md = key == NULL ? NULL : EVP_MD_CTX_new();
  int ok = md != NULL && EVP_DigestSignInit(md, &pctx, NULL, NULL, key) == 1 &&
           EVP_PKEY_CTX_set1_signature_context_string(pctx, nonnull(ctx), ctx_len) == 1 &&
           EVP_DigestSign(md, sig, &n, nonnull(msg), msg_len) == 1 && n == TPQ_MLDSA65_SIG_BYTES;
  EVP_MD_CTX_free(md);
  EVP_PKEY_free(key);
  ERR_clear_error();
  return ok;
}

int tpq_mldsa65_verify(const uint8_t pk[TPQ_MLDSA65_PK_BYTES], const uint8_t *msg,
                       size_t msg_len, const uint8_t *ctx, size_t ctx_len,
                       const uint8_t sig[TPQ_MLDSA65_SIG_BYTES]) {
  EVP_PKEY_CTX *pctx = NULL;
  EVP_PKEY *pub = EVP_PKEY_pqdsa_new_raw_public_key(NID_MLDSA65, pk, TPQ_MLDSA65_PK_BYTES);
  EVP_MD_CTX *md = pub == NULL ? NULL : EVP_MD_CTX_new();
  int ok = md != NULL && EVP_DigestVerifyInit(md, &pctx, NULL, NULL, pub) == 1 &&
           EVP_PKEY_CTX_set1_signature_context_string(pctx, nonnull(ctx), ctx_len) == 1 &&
           EVP_DigestVerify(md, sig, TPQ_MLDSA65_SIG_BYTES, nonnull(msg), msg_len) == 1;
  EVP_MD_CTX_free(md);
  EVP_PKEY_free(pub);
  ERR_clear_error();
  return ok;
}
