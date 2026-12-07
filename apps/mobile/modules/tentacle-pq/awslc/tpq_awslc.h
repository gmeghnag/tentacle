// The ONLY header Swift sees of aws-lc (docs/feat/pq-ios-awslc.md): byte
// buffers and lengths, no OpenSSL type. `tpq_awslc.c` is compiled with
// `-DBORINGSSL_PREFIX=TENTACLE_AWSLC` and merged into each slice's static
// library by `scripts/awslc-ios.ts`, so the prefix macro never reaches Swift.
//
// Every function returns 1 (or a non-NULL key) on success, 0 (or NULL) on any
// failure, and leaves aws-lc's error queue empty. The caller checks every
// length BEFORE calling (the buffers below are fixed-size).
#ifndef TPQ_AWSLC_H
#define TPQ_AWSLC_H

#include <stddef.h>
#include <stdint.h>

#define TPQ_MLKEM768_SEED_BYTES 64
#define TPQ_MLKEM768_EK_BYTES 1184
#define TPQ_MLKEM768_DK_BYTES 2400
#define TPQ_MLKEM768_CT_BYTES 1088
#define TPQ_MLKEM768_SS_BYTES 32
#define TPQ_MLDSA65_SEED_BYTES 32
#define TPQ_MLDSA65_PK_BYTES 1952
#define TPQ_MLDSA65_SIG_BYTES 3309

// An ML-KEM-768 decapsulation key, held natively (an `EVP_PKEY`). Opaque.
typedef struct tpq_kem_key tpq_kem_key;

// ML-KEM-768 (FIPS 203)
tpq_kem_key *tpq_mlkem768_keygen(uint8_t ek[TPQ_MLKEM768_EK_BYTES]);
// TESTS ONLY (O4): the experimental deterministic keygen, seed = d ‖ z.
tpq_kem_key *tpq_mlkem768_from_seed(const uint8_t seed[TPQ_MLKEM768_SEED_BYTES],
                                    uint8_t ek[TPQ_MLKEM768_EK_BYTES]);
// The stable raw import of the 2400-byte `dk` (tests: the NIST decaps rows).
tpq_kem_key *tpq_mlkem768_from_dk(const uint8_t dk[TPQ_MLKEM768_DK_BYTES]);
int tpq_mlkem768_dk(const tpq_kem_key *key, uint8_t dk[TPQ_MLKEM768_DK_BYTES]);
int tpq_mlkem768_decaps(const tpq_kem_key *key, const uint8_t ct[TPQ_MLKEM768_CT_BYTES],
                        uint8_t ss[TPQ_MLKEM768_SS_BYTES]);
void tpq_mlkem768_free(tpq_kem_key *key);
int tpq_mlkem768_encaps(const uint8_t ek[TPQ_MLKEM768_EK_BYTES],
                        uint8_t ct[TPQ_MLKEM768_CT_BYTES], uint8_t ss[TPQ_MLKEM768_SS_BYTES]);

// ML-DSA-65 (FIPS 204), with the FIPS 204 context string (at most 255 bytes).
int tpq_mldsa65_generate(uint8_t pk[TPQ_MLDSA65_PK_BYTES], uint8_t seed[TPQ_MLDSA65_SEED_BYTES]);
int tpq_mldsa65_pk_from_seed(const uint8_t seed[TPQ_MLDSA65_SEED_BYTES],
                             uint8_t pk[TPQ_MLDSA65_PK_BYTES]);
int tpq_mldsa65_sign(const uint8_t seed[TPQ_MLDSA65_SEED_BYTES], const uint8_t *msg,
                     size_t msg_len, const uint8_t *ctx, size_t ctx_len,
                     uint8_t sig[TPQ_MLDSA65_SIG_BYTES]);
int tpq_mldsa65_verify(const uint8_t pk[TPQ_MLDSA65_PK_BYTES], const uint8_t *msg,
                       size_t msg_len, const uint8_t *ctx, size_t ctx_len,
                       const uint8_t sig[TPQ_MLDSA65_SIG_BYTES]);

#endif
