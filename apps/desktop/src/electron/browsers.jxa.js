ObjC.import("AppKit");
// oxlint-disable-next-line no-unused-vars -- osascript calls run as the script entry point.
function run() {
  const files = $.NSFileManager.defaultManager;
  const apps = $.NSWorkspace.sharedWorkspace.URLsForApplicationsToOpenURL(
    $.NSURL.URLWithString("https://example.com"),
  ).js;
  return JSON.stringify(
    apps.map((url) => ({
      bundleId: String($.NSBundle.bundleWithURL(url).bundleIdentifier.js || ""),
      name: String(files.displayNameAtPath(url.path).js).replace(/\.app$/, ""),
    })),
  );
}
