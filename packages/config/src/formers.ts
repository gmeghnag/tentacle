/**
 * The SHA-256 of every text the first-run `config.jsonc` has ever been (the
 * releases v0.1.0 to v0.12.0 and the build before the short file). A file that
 * equals one of them is untouched: `tentacle config migrate` may offer it the
 * new first-run file (docs/feat/model-providers-s3b.md C4).
 */
import { createHash } from "node:crypto";

export const FORMER_DEFAULT_CONFIG_SHA256: readonly string[] = [
  "0ec659241c0e5a9f3667b3ccbdc902d6fe01fecffd8d05648f5449b266bd273b",
  "20304f91dc9c0de2c725e478d04fd36391d13ea28226e1ebd87be69118346e56",
  "75756c0401260b2f815c9e2cedd4521773787162bbbd2fa88a9a12896390088d",
  "78f08b00ecacadb15192f093f518c215f8524edd62b81f21ba969db1a0a5ef7b",
  "825a3f7548d70a95205ecfdc2ba32b09281aad5333340472d5a98c91466df876",
  "83b988d25b13d7b2aa21240089e7854b997e525808cbf94742b4404529e323d9",
  "85132db4d691f65a15e97f019d8b9dcc5f254af6cf2ade30276be8d7bcbc37af",
  "8c57916079c28a5e8979ad8b76ecc452a3b8f9c20d3ce62666a4f492cbe3c6d0",
  "a4d6a6e13e6e570ecce35e0be31d61334998a5eb461eed2e51d51b965e50e6f6",
  "ab76af87f509c155201e6cba2e9f72bb8c8db4fab057ea54ac6a59cd4739c0fb",
  "d5c4a4b7f782a231cecb8759e186b4d52f16691fe36f9bdee9ff995d442c3a14",
  "f6959e7ec483b8a2245f6c0c843fda3000b7d1f46a4d18f9035ed5f648bd8739",
];

/** Whether `text` is, byte for byte, a first-run file an older build wrote. */
export function isFormerDefaultConfig(text: string): boolean {
  return FORMER_DEFAULT_CONFIG_SHA256.includes(createHash("sha256").update(text).digest("hex"));
}
