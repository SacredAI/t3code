import type { TypstProblem } from "@t3tools/contracts";
import type { ComponentProps } from "react";

import { FileSurfaceNotice } from "./fileSurfaceChrome";
import { PdfPassageViewer } from "./PdfPassageViewer";

/** A Typst document's pages, open for comments, under whatever stops its source from compiling. */
export function TypstDocument(props: {
  readonly problems: readonly TypstProblem[];
  readonly pages: ComponentProps<typeof PdfPassageViewer> | null;
}) {
  return (
    <>
      {props.problems.length > 0 ? (
        <FileSurfaceNotice>
          <ul className="max-h-24 overflow-y-auto">
            {props.problems.map(({ path, line, message }) => (
              <li key={`${path}:${line}:${message}`} className="wrap-break-word">
                <span className="font-mono">{`${path}:${line}`}</span> {message}
              </li>
            ))}
          </ul>
        </FileSurfaceNotice>
      ) : null}
      {props.pages ? <PdfPassageViewer {...props.pages} /> : null}
    </>
  );
}
