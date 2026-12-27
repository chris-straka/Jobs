import { afterEach, describe, expect, it } from "bun:test";
import { readJob } from "./read.js";

const CFG = { url: "http://model.test", key: null, model: "deepseek-flash" };
const INPUT = {
  url: "https://acmelabs.com/careers/1",
  title: "Systems Analyst | Acme",
  names: ["Acme Labs"],
  description: "Acme Labs is hiring a Systems Analyst in Toronto.",
};
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function modelSays(content: string): void {
  globalThis.fetch = (async () =>
    Response.json({ choices: [{ message: { content } }] })) as unknown as typeof fetch;
}

const NOTHING = { title: null, company: null, country: null, track: null };

describe("readJob", () => {
  it("returns the model's reading", async () => {
    const facts = { title: "Systems Analyst", company: "Acme Labs", country: "ca", track: "csa" };
    modelSays(JSON.stringify(facts));
    expect(await readJob(INPUT, CFG)).toEqual(facts as never);
  });

  it("drops names that aren't on the page and values it doesn't know", async () => {
    modelSays('{"title":"Chief Wizard","company":"Globex","country":"unknown","track":"pm"}');
    expect(await readJob(INPUT, CFG)).toEqual(NOTHING);
  });

  it("tells another country apart from no answer", async () => {
    modelSays('{"country":"other"}');
    expect(await readJob(INPUT, CFG)).toEqual({ ...NOTHING, country: "other" });
  });

  it("says nothing when the model is off, down or talking nonsense", async () => {
    expect(await readJob(INPUT, null)).toEqual(NOTHING);
    modelSays("sorry, no");
    expect(await readJob(INPUT, CFG)).toEqual(NOTHING);
    globalThis.fetch = (async () => {
      throw new Error("refused");
    }) as unknown as typeof fetch;
    expect(await readJob(INPUT, CFG)).toEqual(NOTHING);
  });
});
