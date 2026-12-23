import type { TypstPoint, TypstProblem } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as NodeURL from "node:url";

/** Answers arrive in milliseconds; a point with no source behind it gets none. */
const LOCATE_TIMEOUT = "400 millis";
const DIAGNOSTIC_ERROR = 1;

const Message = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Schema.Unknown),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
type Message = typeof Message.Type;
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message));

const Position = Schema.Struct({ line: Schema.Number });
const decodeShownDocument = Schema.decodeUnknownOption(
  Schema.Struct({ uri: Schema.String, selection: Schema.Struct({ start: Position }) }),
);
const decodeCompileStatus = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Literals(["compiling", "compileSuccess", "compileError"]) }),
);
const decodeDiagnostics = Schema.decodeUnknownOption(
  Schema.Struct({
    uri: Schema.String,
    diagnostics: Schema.Array(
      Schema.Struct({
        message: Schema.String,
        severity: Schema.optionalKey(Schema.Number),
        range: Schema.Struct({ start: Position }),
      }),
    ),
  }),
);
const decodePreview = Schema.decodeUnknownEffect(Schema.Struct({ dataPlanePort: Schema.Number }));
const decodeExport = Schema.decodeUnknownEffect(Schema.Struct({ path: Schema.String }));

export class TinymistError extends Schema.TaggedError<TinymistError>()("TinymistError", {
  operation: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Tinymist failed: ${this.operation}.`;
  }
}

export type TinymistStatus =
  | { readonly _tag: "compiled" }
  | { readonly _tag: "failed"; readonly problems: ReadonlyArray<TypstProblem> };

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const HEADER_END = encoder.encode("\r\n\r\n");

/** Splits a language server's output into message bodies, returning the unfinished rest. */
export function splitLspFrames(bytes: Uint8Array): readonly [Uint8Array, ReadonlyArray<string>] {
  const bodies: string[] = [];
  let rest = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (;;) {
    const headerEnd = rest.indexOf(HEADER_END);
    if (headerEnd < 0) break;
    const length = Number(
      /Content-Length: (\d+)/i.exec(rest.toString("latin1", 0, headerEnd))?.[1],
    );
    const start = headerEnd + HEADER_END.length;
    if (rest.length < start + length) break;
    bodies.push(decoder.decode(rest.subarray(start, start + length)));
    rest = rest.subarray(start + length);
  }
  return [rest, bodies];
}

/**
 * One Tinymist language server that keeps `main` compiled as files on disk change. The language
 * server alone offers live compiling, PDF export and point lookup over the same compiled pages.
 */
export const openTinymist = Effect.fn("Tinymist.open")(function* (input: {
  readonly executable: string;
  readonly root: string;
  readonly main: string;
  /** Where exports are written, without the `.pdf`. */
  readonly output: string;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fail = (operation: string) => (cause: unknown) => new TinymistError({ operation, cause });

  const outgoing = yield* Queue.unbounded<Uint8Array>();
  const child = yield* spawner
    .spawn(
      ChildProcess.make(input.executable, ["lsp"], {
        cwd: input.root,
        stdin: Stream.fromQueue(outgoing),
        stderr: "ignore",
        forceKillAfter: "2 seconds",
      }),
    )
    .pipe(Effect.mapError(fail("start")));

  const post = (message: Message) => {
    const body = encoder.encode(encodeJson({ jsonrpc: "2.0", ...message }));
    return Queue.offerAll(outgoing, [
      encoder.encode(`Content-Length: ${body.byteLength}\r\n\r\n`),
      body,
    ]);
  };

  const pending = new Map<Message["id"], Deferred.Deferred<unknown, TinymistError>>();
  // The latest status is the only one that still describes the document.
  const statuses = yield* Queue.sliding<TinymistStatus>(1);
  const problems = new Map<string, ReadonlyArray<TypstProblem>>();
  let broken = false;
  let shown: Deferred.Deferred<{ readonly path: string; readonly line: number }> | null = null;

  const reportProblems = Effect.suspend(() => {
    const found = [...problems.values()].flat();
    return broken && found.length > 0
      ? Queue.offer(statuses, { _tag: "failed", problems: found })
      : Effect.void;
  });

  const receive = Effect.fnUntraced(function* (message: Message) {
    if (message.method === undefined) {
      const reply = pending.get(message.id);
      pending.delete(message.id);
      if (reply === undefined) return;
      yield* message.error === undefined
        ? Deferred.succeed(reply, message.result)
        : Deferred.fail(reply, new TinymistError({ operation: "request", cause: message.error }));
      return;
    }
    if (message.id !== undefined) yield* post({ id: message.id, result: null });
    switch (message.method) {
      // Tinymist answers a point lookup by asking its editor to show the source.
      case "window/showDocument": {
        const document = decodeShownDocument(message.params);
        if (shown === null || Option.isNone(document)) return;
        yield* Deferred.succeed(shown, {
          path: NodeURL.fileURLToPath(document.value.uri),
          line: document.value.selection.start.line + 1,
        });
        return;
      }
      case "tinymist/compileStatus": {
        const status = Option.getOrUndefined(decodeCompileStatus(message.params))?.status;
        if (status === "compileSuccess") {
          broken = false;
          yield* Queue.offer(statuses, { _tag: "compiled" });
        } else if (status === "compileError") {
          broken = true;
          yield* reportProblems;
        }
        return;
      }
      case "textDocument/publishDiagnostics": {
        const report = decodeDiagnostics(message.params);
        if (Option.isNone(report)) return;
        const path = NodeURL.fileURLToPath(report.value.uri);
        problems.set(
          path,
          report.value.diagnostics
            .filter(({ severity }) => severity === DIAGNOSTIC_ERROR)
            .map(({ message, range }) => ({ path, line: range.start.line + 1, message })),
        );
        yield* reportProblems;
      }
    }
  });

  const ended = yield* child.stdout.pipe(
    Stream.mapAccum(
      (): Uint8Array => new Uint8Array(),
      (rest, chunk: Uint8Array) => splitLspFrames(Buffer.concat([rest, chunk])),
    ),
    Stream.runForEach((body) =>
      Option.match(decodeMessage(body), { onNone: () => Effect.void, onSome: receive }),
    ),
    Effect.mapError(fail("read")),
    Effect.andThen(Effect.fail(new TinymistError({ operation: "exited" }))),
    Effect.forkScoped,
  );

  let nextId = 0;
  const request = Effect.fnUntraced(function* (method: string, params: unknown) {
    const id = ++nextId;
    const reply = yield* Deferred.make<unknown, TinymistError>();
    pending.set(id, reply);
    yield* post({ id, method, params });
    return yield* Deferred.await(reply).pipe(
      Effect.ensuring(Effect.sync(() => pending.delete(id))),
    );
  });
  const command = (name: string, ...args: ReadonlyArray<unknown>) =>
    request("workspace/executeCommand", { command: `tinymist.${name}`, arguments: args });

  const rootUri = NodeURL.pathToFileURL(input.root).href;
  yield* request("initialize", {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: "root" }],
    capabilities: {},
    initializationOptions: {
      rootPath: input.root,
      outputPath: input.output,
      exportPdf: "never",
      compileStatus: "enable",
    },
  });
  yield* post({ method: "initialized", params: {} });
  yield* command("pinMain", input.main);
  const { dataPlanePort } = yield* command("doStartPreview", [
    "--data-plane-host",
    "127.0.0.1:0",
    input.main,
  ]).pipe(Effect.flatMap(decodePreview), Effect.mapError(fail("preview")));

  const pages = yield* Socket.makeWebSocket(`ws://127.0.0.1:${dataPlanePort}`, {
    openTimeout: "10 seconds",
  });
  const { pull } = yield* pages.reader.pipe(Effect.mapError(fail("connect")));
  const writer = yield* pages.writer;
  // The socket also streams its own rendering of the pages, which the PDF replaces.
  yield* pull.pipe(Effect.forever, Effect.ignore, Effect.forkScoped);

  const lookups = yield* Semaphore.make(1);
  const locate = Effect.fn("Tinymist.locate")(function* (point: TypstPoint) {
    const answer = yield* Deferred.make<{ readonly path: string; readonly line: number }>();
    shown = answer;
    yield* writer
      .write(`src-point ${encodeJson({ page_no: point.page, x: point.x, y: point.y })}`)
      .pipe(Effect.mapError(fail("locate")));
    return yield* Deferred.await(answer).pipe(
      Effect.timeoutOption(LOCATE_TIMEOUT),
      Effect.map(Option.getOrNull),
    );
  }, lookups.withPermits(1));

  return {
    /** The next compile result; results nobody took are dropped for newer ones. */
    nextStatus: Queue.take(statuses),
    /** Writes the last compiled pages, always the same bytes for the same pages, and returns the path. */
    exportPdf: command("exportPdf", input.main, { creationTimestamp: "0" }, { write: true }).pipe(
      Effect.flatMap(decodeExport),
      Effect.map(({ path }) => path),
      Effect.mapError(fail("export")),
    ),
    /** The source behind a point on a page, or null where there is none. */
    locate,
    /** Fails once the process is gone. */
    ended,
  };
});
