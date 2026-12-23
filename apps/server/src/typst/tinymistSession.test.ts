import { describe, expect, it } from "vite-plus/test";

import { splitLspFrames } from "./tinymistSession.ts";

const frame = (body: string) =>
  Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);

describe("splitLspFrames", () => {
  it("reads messages however the pipe cuts them", () => {
    const bodies = ['{"message":"unbekannte Größe"}', "{}", '{"id":1}'];
    const output = Buffer.concat(bodies.map(frame));
    for (let cut = 0; cut <= output.length; cut++) {
      const [rest, first] = splitLspFrames(output.subarray(0, cut));
      const [left, second] = splitLspFrames(Buffer.concat([rest, output.subarray(cut)]));
      expect([...first, ...second]).toEqual(bodies);
      expect(left).toHaveLength(0);
    }
  });
});
