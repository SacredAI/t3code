import { Rolldown } from "vite-plus/pack";

const desktopPreview = `${import.meta.dirname}/../../desktop/src/preview`;
const guest = `${desktopPreview}/StreamedGuest.ts`;

const bundle = async (options: Rolldown.InputOptions, name: string) => {
  const build = await Rolldown.rolldown({ ...options, platform: "browser" });
  try {
    const { output } = await build.generate({ format: "iife", name, minify: true });
    return output[0].code;
  } finally {
    await build.close();
  }
};

/** The desktop app's annotation overlay as scripts for a page that a server streams. */
export const bundleAnnotationOverlay = async () => {
  const [overlay, pageWorld] = await Promise.all([
    bundle(
      {
        input: `${desktopPreview}/PickPreload.ts`,
        resolve: {
          alias: {
            electron: guest,
            "./PageWorldBridge.ts": guest,
            "./RecordingCursor.ts": guest,
            "./AnnotationStyles.generated.ts": guest,
          },
        },
      },
      "overlay",
    ),
    bundle({ input: `${desktopPreview}/PageWorld.ts` }, "pageWorld"),
  ]);
  return {
    /** For an isolated world of the page, where it defines `__t3Annotation`. */
    overlay: `if (window === top) {\n${overlay}\n}`,
    /** A function for the page's own world, called on the element it describes. */
    describeElement: `function () {\n${pageWorld}\nreturn pageWorld.installPageWorld({}).elementContext(this);\n}`,
  };
};
