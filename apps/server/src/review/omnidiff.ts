import type { PinnedTool } from "../pinnedTool.ts";

const WINDOWS_ASSET = {
  name: "omnidiff-x86_64-pc-windows-msvc.zip",
  sha256: "ec03eedc361cc3149e49d76f77180e0a405f4ddb91c50c73dbe5b1fbaf672cec",
  executable: "omnidiff.exe",
};

export const OMNIDIFF: PinnedTool = {
  name: "omnidiff",
  version: "0.8.0",
  downloadUrl: "https://github.com/ivankovic/omnidiff/releases/download/v0.8.0",
  // The musl builds are static, so they run on any distribution.
  assets: {
    "darwin-arm64": {
      name: "omnidiff-aarch64-apple-darwin.tar.gz",
      sha256: "610aeb5ecb179fd74f39254ae370bfe68a2e204bd2273e965590f2acac0c0555",
      executable: "omnidiff",
    },
    "darwin-x64": {
      name: "omnidiff-x86_64-apple-darwin.tar.gz",
      sha256: "f88a89c83bd376f3aa1f990cd4666cd6d84450c6661cc72d9eaacf7fa82a848f",
      executable: "omnidiff",
    },
    "linux-arm64": {
      name: "omnidiff-aarch64-unknown-linux-musl.tar.gz",
      sha256: "3b9ec29cd31a3f042be4039e6625ba99d3cac8c46a496d2241af1120555004c5",
      executable: "omnidiff",
    },
    "linux-x64": {
      name: "omnidiff-x86_64-unknown-linux-musl.tar.gz",
      sha256: "02f5324ddb146b1ac9500df268095765b6a69b293a2e053920725705ccbf8843",
      executable: "omnidiff",
    },
    "win32-x64": WINDOWS_ASSET,
    // omnidiff has no Windows ARM64 build; Windows 11 on ARM runs x64 under emulation.
    "win32-arm64": WINDOWS_ASSET,
  },
};
