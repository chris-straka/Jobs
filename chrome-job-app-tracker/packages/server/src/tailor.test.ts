import { describe, expect, it } from "bun:test";
import { readStream } from "./model.js";
import { fillPage } from "./tailor.js";

describe("fillPage", () => {
  it("fills from the top, charges each title once, and skips what doesn't fit", () => {
    const ranked = [
      { project: "a", id: "1" },
      { project: "b", id: "1" },
      { project: "a", id: "2" },
      { project: "c", id: "1" },
    ];
    const lines = { "a:1": 2, "b:1": 9, "a:2": 2, "c:1": 1 };
    expect(fillPage(ranked, lines, 9)).toEqual([ranked[0], ranked[2], ranked[3]]);
  });
});

describe("readStream", () => {
  const stream = (...chunks: string[]): ReadableStream<Uint8Array> =>
    new Blob(chunks).stream() as ReadableStream<Uint8Array>;
  const word = (delta: object, finish: string | null = null): string =>
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;

  it("keeps the answer and leaves out the thinking", async () => {
    const reply = stream(
      word({ reasoning_content: "hmm" }),
      word({ content: '{"a"' }),
      word({ content: ":1}" }, "stop"),
      "data: [DONE]\n\n",
    );
    expect(await readStream(reply)).toBe('{"a":1}');
  });

  it("refuses a reply that was cut off", () => {
    expect(readStream(stream(word({ content: '{"a"' })))).rejects.toThrow("cut off");
  });
});
