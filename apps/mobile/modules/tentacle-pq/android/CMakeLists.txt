# libtentaclepq.so (docs/feat/pq-native-android.md): the SAME shim as iOS
# (../awslc/tpq_awslc.c, A2) + the JNI glue, over aws-lc's prefixed libcrypto
# vendored by `bun scripts/awslc-android.ts` (never committed).
cmake_minimum_required(VERSION 3.22.1)
project(tentaclepq C)

option(TPQ_TEST_JNI "Compile the test-only seed route (debug builds only)" OFF)

set(TPQ_VENDOR ${CMAKE_CURRENT_SOURCE_DIR}/vendor/${ANDROID_ABI})
if(NOT EXISTS ${TPQ_VENDOR}/libcrypto.a)
  message(FATAL_ERROR "aws-lc for Android missing (${ANDROID_ABI}) — run: bun scripts/awslc-android.ts")
endif()

add_library(tpq_awslc_crypto STATIC IMPORTED)
set_target_properties(tpq_awslc_crypto PROPERTIES IMPORTED_LOCATION ${TPQ_VENDOR}/libcrypto.a)

set(TPQ_SOURCES
  ${CMAKE_CURRENT_SOURCE_DIR}/../awslc/tpq_awslc.c
  ${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/tpq_jni.c)
if(TPQ_TEST_JNI)
  list(APPEND TPQ_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/tpq_jni_test.c)
endif()

add_library(tentaclepq SHARED ${TPQ_SOURCES})
target_compile_definitions(tentaclepq PRIVATE BORINGSSL_PREFIX=TENTACLE_AWSLC)
target_include_directories(tentaclepq PRIVATE
  ${TPQ_VENDOR}/symbol_prefix_include
  ${TPQ_VENDOR}/include
  ${CMAKE_CURRENT_SOURCE_DIR}/../awslc)
target_compile_options(tentaclepq PRIVATE -O2 -Wall -Werror -fvisibility=hidden
  -ffunction-sections -fdata-sections)
target_link_options(tentaclepq PRIVATE
  -Wl,--gc-sections
  -Wl,-z,max-page-size=16384
  -Wl,--exclude-libs,ALL
  -Wl,--version-script=${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/tpq_exports.map)
target_link_libraries(tentaclepq PRIVATE tpq_awslc_crypto)
