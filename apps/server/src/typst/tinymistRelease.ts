import type { PinnedTool } from "../pinnedTool.ts";

/** Compiles Typst and maps pages back to source: https://github.com/Myriad-Dreamin/tinymist */
export const TINYMIST: PinnedTool = {
  name: "tinymist",
  version: "0.15.14",
  downloadUrl: "https://github.com/Myriad-Dreamin/tinymist/releases/download/v0.15.14",
  // The musl builds are static, so they run on any distribution.
  assets: {
    "darwin-arm64": {
      name: "tinymist-aarch64-apple-darwin.tar.gz",
      sha256: "2fb28a4d3e31e0e5502cb9243561a94f594bfbd6a3caeed0ead71d2fbbc41669",
      executable: "tinymist-aarch64-apple-darwin/tinymist",
    },
    "darwin-x64": {
      name: "tinymist-x86_64-apple-darwin.tar.gz",
      sha256: "d95aa2621b6b4f5493a22cbfa901a4d3cc1ca225d80e511fe263fa184f57e68d",
      executable: "tinymist-x86_64-apple-darwin/tinymist",
    },
    "linux-arm64": {
      name: "tinymist-aarch64-unknown-linux-musl.tar.gz",
      sha256: "4d0b806547def476391d5a67c0db7ffb52ed1e02e3078ff957981886f3f0e1d9",
      executable: "tinymist-aarch64-unknown-linux-musl/tinymist",
    },
    "linux-x64": {
      name: "tinymist-x86_64-unknown-linux-musl.tar.gz",
      sha256: "425ec02e3371a0f5d8368fb27d50e7db17d0c7d7f5f9f98821cc55fd5440c4ea",
      executable: "tinymist-x86_64-unknown-linux-musl/tinymist",
    },
    "win32-arm64": {
      name: "tinymist-aarch64-pc-windows-msvc.zip",
      sha256: "eea7e49a9f1fbfd2026b4da87a097e9d605afa49adf68b694553e15a92f87c41",
      executable: "tinymist.exe",
    },
    "win32-x64": {
      name: "tinymist-x86_64-pc-windows-msvc.zip",
      sha256: "be57e4a5776ebebc231e9562f67454bf65f77633f5c29951e9c4dba9a83a99d1",
      executable: "tinymist.exe",
    },
  },
};
