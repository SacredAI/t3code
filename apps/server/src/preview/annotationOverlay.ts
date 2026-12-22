type AnnotationOverlay = Awaited<
  ReturnType<typeof import("../../scripts/annotationOverlay.ts").bundleAnnotationOverlay>
>;

let bundled: Promise<AnnotationOverlay> | undefined;

/** The CLI has no source tree, so `vp pack` replaces this module with what it returns. */
export const annotationOverlay = (): Promise<AnnotationOverlay> =>
  (bundled ??= import("../../scripts/annotationOverlay.ts").then((module) =>
    module.bundleAnnotationOverlay(),
  ));
