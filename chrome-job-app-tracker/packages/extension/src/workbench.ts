import {
  AiId,
  ChatAnswer,
  ChatHistory,
  LetterResponse,
  type ChatDoc,
  type ChatEdit,
  type ChatTurn,
} from "@jat/shared";

const NAMES: Record<AiId, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  deepseek: "DeepSeek",
};
const PICKED_KEY = "chatPicked";
const SAVE_DELAY_MS = 600;

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

interface Host {
  base: () => string;
  /** Changes the resume and shows the result. @throws with the server's reason */
  changeResume: (change: { part: string; to?: string; text?: string }) => Promise<void>;
  closeEditor: () => void;
}

/** The letter and the chat beside the resume: everything about one saved job. */
export function createWorkbench(host: Host) {
  let folder = "";
  let doc: ChatDoc = "resume";
  let turns: ChatTurn[] = [];
  /** What the resume says now, by part; empty when it can't be changed here. */
  let parts = new Map<string, string>();
  let sent = false;
  let picked = new Set<AiId>(["claude"]);
  let asking: AbortController | undefined;

  const body = el<HTMLTextAreaElement>("letter-body");
  const to = el<HTMLInputElement>("letter-to");

  const post = async (path: string, data: object, signal?: AbortSignal): Promise<unknown> => {
    const res = await fetch(`${host.base()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder, ...data }),
      signal,
    });
    const reply = (await res.json()) as { error?: string };
    if (!res.ok) throw new Error(reply.error ?? "That didn't work.");
    return reply;
  };
  const get = (path: string): Promise<Response> =>
    fetch(`${host.base()}/api/saved${path}?folder=${encodeURIComponent(folder)}`, {
      signal: AbortSignal.timeout(10000),
    });

  // ---- letter

  let timer: number | undefined;
  let saving: Promise<void> | undefined;
  let unsaved = false;

  async function showLetterPage(letter: LetterResponse): Promise<void> {
    const link = el<HTMLAnchorElement>("letter-page");
    el("letter-note").textContent =
      letter.problem ?? letter.locked ?? (letter.pdf ? "Saved. Fits one page." : "");
    el("letter-note").classList.toggle("problem", letter.problem !== undefined);
    if (!letter.pdf) {
      link.hidden = true;
      return;
    }
    const res = await get("/letter.png");
    if (!res.ok) return;
    const img = new Image();
    img.alt = "Your cover letter for this job";
    img.src = URL.createObjectURL(await res.blob());
    try {
      await img.decode();
    } finally {
      URL.revokeObjectURL(img.src);
    }
    link.href = `${host.base()}/api/saved/letter.pdf?folder=${encodeURIComponent(folder)}`;
    link.replaceChildren(img);
    link.hidden = false;
  }

  /** One save at a time; words typed during one go out in the next. */
  function saveLetter(): Promise<void> {
    window.clearTimeout(timer);
    saving ??= (async () => {
      try {
        while (unsaved) {
          unsaved = false;
          const saved = await post("/api/letter", { to: to.value, body: body.value });
          if (!unsaved) await showLetterPage(LetterResponse.parse(saved));
        }
      } catch (err) {
        unsaved = true;
        el("letter-note").textContent = `Not saved: ${err instanceof Error ? err.message : err}`;
        el("letter-note").classList.add("problem");
      } finally {
        saving = undefined;
      }
    })();
    return saving;
  }

  function letterChanged(): void {
    unsaved = true;
    el("letter-note").textContent = "Saving…";
    el("letter-note").classList.remove("problem");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void saveLetter(), SAVE_DELAY_MS);
    refreshEdits();
  }

  async function flush(): Promise<void> {
    if (unsaved || saving) await saveLetter();
  }

  // ---- chat

  /** Each suggestion's button, kept in step with the words it would change. */
  let buttons: { button: HTMLButtonElement; edit: ChatEdit; doc: ChatDoc }[] = [];

  function refreshEdits(): void {
    for (const { button, edit, doc: about } of buttons) {
      const now = about === "letter" ? body.value : parts.get(edit.part ?? "");
      const fits =
        about === "letter"
          ? edit.before
            ? body.value.split(edit.before).length === 2
            : !body.value.includes(edit.after)
          : now === edit.before;
      // A swapped-in bullet has its own id, so look for its words anywhere.
      const done =
        about === "letter"
          ? edit.after !== "" && body.value.includes(edit.after)
          : [...parts.values()].includes(edit.after);
      button.disabled = sent || !fits;
      button.textContent = fits ? "Apply" : done ? "Applied" : "Text has changed";
    }
  }

  async function apply(edit: ChatEdit, about: ChatDoc): Promise<void> {
    if (about === "resume") {
      await host.changeResume({
        part: edit.part ?? "",
        ...(edit.to ? { to: edit.to } : { text: edit.after }),
      });
      return;
    }
    const at = edit.before ? body.value.indexOf(edit.before) : body.value.trimEnd().length;
    const end = edit.before ? at + edit.before.length : body.value.length;
    body.focus();
    body.setSelectionRange(at, end);
    const text = !edit.before && at > 0 ? `\n\n${edit.after}` : edit.after;
    // Not .value: this way Undo takes it back.
    if (text) document.execCommand("insertText", false, text);
    else document.execCommand("delete");
  }

  function editNode(edit: ChatEdit, about: ChatDoc): HTMLElement {
    const node = make("div", "edit");
    if (edit.before) node.append(make("del", "", edit.before));
    if (edit.after) node.append(make("ins", "", edit.after));
    if (edit.check) node.append(make("p", "problem", edit.check));
    if (about === "resume" && !edit.to && edit.part !== "summary")
      node.append(make("p", "hint", "Future resumes get this wording too."));
    const button = make("button", "", "Apply");
    button.type = "button";
    const problem = make("p", "problem");
    problem.setAttribute("role", "alert");
    button.addEventListener("click", () => {
      button.disabled = true;
      problem.textContent = "";
      apply(edit, about)
        .catch((err: unknown) => {
          problem.textContent = err instanceof Error ? err.message : String(err);
        })
        .finally(refreshEdits);
    });
    buttons.push({ button, edit, doc: about });
    node.append(button, problem);
    return node;
  }

  function answerNode(answer: ChatAnswer, about: ChatDoc): HTMLElement {
    const node = make("article", "answer");
    const name = make("b", "", NAMES[answer.ai]);
    if (answer.via) name.append(` · ${answer.via} stood in`);
    node.append(name);
    if (answer.reply) node.append(make("p", "", answer.reply));
    node.append(...answer.edits.map((e) => editNode(e, about)));
    return node;
  }

  function turnNode(message: string, answers: HTMLElement[]): HTMLElement {
    const node = make("div", "turn");
    const row = make("div", "answers");
    row.append(...answers);
    node.append(make("p", "asked", message), row);
    return node;
  }

  function showTurns(): void {
    buttons = [];
    const log = el("chat-log");
    log.replaceChildren(
      ...turns
        .filter((t) => t.doc === doc)
        .map((t) =>
          turnNode(
            t.message,
            t.answers.map((a) => answerNode(a, t.doc)),
          ),
        ),
    );
    showLatest();
    refreshEdits();
  }

  /** The last question at the top, so its answers read from their start. */
  function showLatest(): void {
    const log = el("chat-log");
    const last = log.lastElementChild;
    if (last) log.scrollTop += last.getBoundingClientRect().top - log.getBoundingClientRect().top;
    el("chat-fold").hidden = !last;
  }

  /** Out of the way, for the whole page above it. */
  function fold(away: boolean): void {
    el("chat-log").hidden = away;
    el("chat-fold").textContent = away ? "Show chat" : "Hide chat";
    if (!away) showLatest();
  }

  async function ask(ais: AiId[]): Promise<void> {
    const box = el<HTMLTextAreaElement>("chat-text");
    const message = box.value.trim();
    if (!message || asking || ais.length === 0) return;
    const run = (asking = new AbortController());
    const about = doc;
    const from = folder;
    box.value = "";
    showAsking();
    const cards = ais.map((ai) => {
      const card = make("article", "answer");
      card.append(make("b", "", NAMES[ai]), make("p", "hint thinking", "Thinking…"));
      return card;
    });
    const log = el("chat-log");
    log.append(turnNode(message, cards));
    fold(false);
    showLatest();
    await flush();
    const turn: ChatTurn = { id: crypto.randomUUID(), doc: about, message, answers: [] };
    await Promise.all(
      ais.map(async (ai, i) => {
        try {
          const data = { doc: about, ai, turn: turn.id, message };
          const answer = ChatAnswer.parse(await post("/api/chat", data, run.signal));
          if (turn.answers.push(answer) === 1 && from === folder) turns.push(turn);
          cards[i].replaceWith(answerNode(answer, about));
          if (turn.answers.length === 1) showLatest();
          refreshEdits();
        } catch (err) {
          if (run.signal.aborted) stopOnServer(`${turn.id}:${ai}`);
          const why = run.signal.aborted
            ? "Stopped."
            : err instanceof Error
              ? err.message
              : String(err);
          cards[i].replaceChildren(make("b", "", NAMES[ai]), make("p", "problem", why));
        }
      }),
    );
    // Nothing came back, so the question is still theirs to send.
    if (turn.answers.length === 0 && !box.value) box.value = message;
    asking = undefined;
    showAsking();
  }

  /** Dropping the request alone would leave the AI running. */
  function stopOnServer(clientId: string): void {
    void fetch(`${host.base()}/api/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId }),
      keepalive: true,
    }).catch(() => undefined);
  }

  function showAsking(): void {
    const busy = asking !== undefined;
    el("chat-ask").textContent = busy ? "Stop" : "Ask";
    el<HTMLButtonElement>("chat-ask").disabled = !busy && picked.size === 0;
    el<HTMLButtonElement>("chat-all").disabled = busy;
  }

  function showPicked(): void {
    for (const b of document.querySelectorAll<HTMLButtonElement>("#chat-who [data-ai]"))
      b.setAttribute("aria-pressed", String(picked.has(b.dataset.ai as AiId)));
    showAsking();
  }

  // ---- both

  function showDoc(next: ChatDoc): void {
    doc = next;
    host.closeEditor();
    el("sheet").hidden = next !== "resume";
    el("letter").hidden = next !== "letter";
    for (const d of ["resume", "letter"])
      el(`tab-${d}`).setAttribute("aria-selected", String(d === next));
    el<HTMLTextAreaElement>("chat-text").placeholder =
      next === "resume" ? "Ask about this résumé" : "Ask about this letter";
    // An answer on its way belongs to the other tab's list: let it finish there.
    if (!asking) showTurns();
  }

  function lock(): void {
    sent = true;
    body.readOnly = to.readOnly = true;
    el("chat-form").hidden = true;
    refreshEdits();
  }

  async function open(which: string, applied: boolean): Promise<void> {
    if (which !== folder) {
      await flush();
      asking?.abort();
      folder = which;
      turns = [];
    }
    sent = false;
    el("chat-form").hidden = false;
    if (applied) lock();
    try {
      const letter = LetterResponse.parse(await (await get("/letter")).json());
      to.value = letter.to;
      body.value = letter.body;
      body.readOnly = to.readOnly = letter.locked !== undefined;
      el("letter-edit").hidden = letter.locked !== undefined;
      await showLetterPage(letter);
      turns = ChatHistory.parse(await (await get("/chat")).json()).turns;
    } catch {
      el("letter-note").textContent = "The letter couldn't load. Restart the server and reopen.";
      el("letter-note").classList.add("problem");
      body.readOnly = to.readOnly = true;
    }
    showDoc(doc);
  }

  function init(): void {
    for (const id of AiId.options) {
      const b = make("button", "", NAMES[id]);
      b.type = "button";
      b.dataset.ai = id;
      b.addEventListener("click", () => {
        if (!picked.delete(id)) picked.add(id);
        void chrome.storage.local.set({ [PICKED_KEY]: [...picked] }).catch(() => undefined);
        showPicked();
      });
      el("chat-who").append(b);
    }
    void chrome.storage.local
      .get([PICKED_KEY])
      .then((stored) => {
        const saved = AiId.array().min(1).safeParse(stored[PICKED_KEY]);
        if (saved.success) picked = new Set(saved.data);
      })
      .catch(() => undefined)
      .finally(showPicked);
    el("tab-resume").addEventListener("click", () => showDoc("resume"));
    el("tab-letter").addEventListener("click", () => showDoc("letter"));
    body.addEventListener("input", letterChanged);
    to.addEventListener("input", letterChanged);
    el("chat-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (asking) asking.abort();
      else void ask(AiId.options.filter((ai) => picked.has(ai)));
    });
    el("chat-fold").addEventListener("click", () => fold(!el("chat-log").hidden));
    el("chat-all").addEventListener("click", () => void ask([...AiId.options]));
    el("chat-text").addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing) return;
      ev.preventDefault();
      void ask(AiId.options.filter((ai) => picked.has(ai)));
    });
    window.addEventListener("pagehide", () => {
      asking?.abort();
      if (!unsaved) return;
      void fetch(`${host.base()}/api/letter`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folder, to: to.value, body: body.value }),
        keepalive: true,
      });
    });
  }

  return {
    init,
    open,
    flush,
    lock,
    setParts(now: Map<string, string>): void {
      parts = now;
      refreshEdits();
    },
  };
}
