import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkProposal,
  type WorkProposalEntry,
  WorkProposalEntryId,
  WorkProposalId,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import {
  editWorkProposalEntry,
  followWorkProposal,
  keepWorkProposalEdits,
  moveWorkProposalEntry,
  removeWorkProposalEntry,
  selectWorkProposalEntry,
  settleWorkProposalWrite,
  takeWorkProposal,
  toggleWorkProposalAfter,
  toggleWorkProposalChangePick,
  workProposalAfterChoices,
  workProposalAfterLabel,
  workProposalChangeMessage,
  workProposalChangeRequest,
  workProposalCloseNeedsConfirm,
  workProposalCreatedLabel,
  workProposalCreateLabel,
  workProposalCreateReady,
  workProposalDraft,
  workProposalDraftState,
  workProposalEstimateValid,
  workProposalHeading,
  workProposalItemTitle,
  workProposalNeighbors,
  workProposalNotTriedLabel,
  workProposalPositionLabel,
  workProposalRowLine,
  workProposalRows,
  workProposalSave,
  workProposalShown,
  workProposalToCreate,
} from "./proposal.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const id = (name: string) => WorkProposalEntryId.make(name);
const entry = (name: string, over: Partial<WorkProposalEntry> = {}): WorkProposalEntry => ({
  id: id(name),
  title: `Title ${name}`,
  body: `Body ${name}`,
  after: [],
  selected: true,
  ...over,
});
const proposal = (
  revision: number,
  entries: ReadonlyArray<WorkProposalEntry>,
  over: Partial<WorkProposal> = {},
): WorkProposal => ({
  id: WorkProposalId.make("p1"),
  threadId: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  sourceId,
  revision,
  state: "open",
  entries,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  ...over,
});
const created = (key: string) =>
  ({
    type: "created",
    ref: { sourceId, itemId: WorkItemId.make(key) },
    key,
    url: null,
  }) as const;

const P0 = proposal(0, [entry("a"), entry("b", { after: [id("a")] }), entry("c")]);

describe("the proposal draft", () => {
  it("keeps edits across a refetch of the same revision", () => {
    const edited = editWorkProposalEntry(workProposalDraft(P0), id("a"), { title: "Mine" });
    const refetched = followWorkProposal(edited, proposal(0, P0.entries));
    expect(refetched).toBe(edited);
    expect(workProposalDraftState(refetched!)).toBe("edited");
  });

  it("follows a new revision when unedited and flags it under edits", () => {
    const next = proposal(1, [entry("a", { title: "Agent's" }), entry("b"), entry("c")]);
    expect(followWorkProposal(workProposalDraft(P0), next)).toStrictEqual(workProposalDraft(next));

    const edited = editWorkProposalEntry(workProposalDraft(P0), id("b"), { body: "My body" });
    const flagged = followWorkProposal(edited, next)!;
    expect(workProposalDraftState(flagged)).toBe("changed");
    expect(flagged.entries).toStrictEqual(edited.entries);
    expect(flagged.current).toBe(next);
    expect(workProposalCreateReady(flagged)).toBe(false);
  });

  it("takes the new list or keeps the owner's edits over it", () => {
    const next = proposal(1, [
      entry("a", { title: "Agent's" }),
      entry("b", { body: "Agent body", after: [id("a")] }),
      entry("c"),
      entry("d"),
    ]);
    const mine = selectWorkProposalEntry(
      editWorkProposalEntry(workProposalDraft(P0), id("b"), { body: "My body" }),
      id("c"),
      false,
    );
    const flagged = followWorkProposal(mine, next)!;

    expect(takeWorkProposal(flagged)).toStrictEqual(workProposalDraft(next));

    const kept = keepWorkProposalEdits(flagged);
    expect(kept.base).toBe(next);
    expect(kept.current).toBeNull();
    expect(kept.entries.map((each) => [each.id, each.title, each.body, each.selected])).toEqual([
      ["a", "Agent's", "Body a", true],
      ["b", "Title b", "My body", true],
      ["c", "Title c", "Body c", false],
      ["d", "Title d", "Body d", true],
    ]);
    expect(workProposalDraftState(kept)).toBe("edited");
  });

  it("keeps the owner's edits over a proposal the agent made again, which renews every uncreated id", () => {
    const base = proposal(1, [
      entry("x", { outcome: created("PROJ-1") }),
      entry("a"),
      entry("b"),
      entry("c"),
    ]);
    let mine = workProposalDraft(base);
    mine = removeWorkProposalEntry(mine, id("a"));
    mine = editWorkProposalEntry(mine, id("b"), { title: "Better b", body: "My body" });
    mine = selectWorkProposalEntry(mine, id("c"), false);
    mine = toggleWorkProposalAfter(mine, id("c"), id("b"));
    mine = moveWorkProposalEntry(mine, id("c"), -1);
    // Proposing again keeps the created entry and gives the rest new ids. The agent took the
    // owner's new title for b, reworded nothing else, and added d.
    const next = proposal(2, [
      base.entries[0]!,
      entry("a2", { title: "Title a" }),
      entry("b2", { title: "Better b", body: "Agent body" }),
      entry("c2", { title: "Title c", body: "Agent c body" }),
      entry("d2", { title: "Title d" }),
    ]);
    const kept = keepWorkProposalEdits(followWorkProposal(mine, next)!);
    expect(kept.base).toBe(next);
    expect(
      kept.entries.map((each) => [each.id, each.title, each.body, each.selected, each.after]),
    ).toEqual([
      ["x", "Title x", "Body x", true, []],
      ["c2", "Title c", "Agent c body", false, [id("b2")]],
      ["b2", "Better b", "My body", true, []],
      ["d2", "Title d", "Body d2", true, []],
    ]);
    expect(workProposalDraftState(kept)).toBe("edited");
  });

  it("keeps an edited or cleared estimate over a new list, and takes the agent's otherwise", () => {
    const base = proposal(1, [
      entry("a", { estimate: "2h" }),
      entry("b", { estimate: "4h" }),
      entry("c", { estimate: "1d" }),
    ]);
    let mine = editWorkProposalEntry(workProposalDraft(base), id("a"), { estimate: "1d 4h" });
    mine = editWorkProposalEntry(mine, id("b"), { estimate: "" });
    const next = proposal(2, [
      entry("a", { estimate: "3h" }),
      entry("b", { estimate: "5h" }),
      entry("c", { estimate: "2d" }),
    ]);
    const followed = followWorkProposal(mine, next)!;
    const kept = keepWorkProposalEdits(followed);
    expect(kept.entries.map((each) => [each.id, each.estimate])).toEqual([
      ["a", "1d 4h"],
      ["b", undefined],
      ["c", "2d"],
    ]);
    expect(takeWorkProposal(followed).entries.map((each) => [each.id, each.estimate])).toEqual([
      ["a", "3h"],
      ["b", "5h"],
      ["c", "2d"],
    ]);
  });

  it("pairs reworded entries in order, but not when the agent split one", () => {
    const base = proposal(1, [entry("a"), entry("b"), entry("c")]);
    const mine = selectWorkProposalEntry(
      editWorkProposalEntry(workProposalDraft(base), id("c"), { body: "My c body" }),
      id("b"),
      false,
    );
    const reworded = proposal(2, [
      entry("a2", { title: "Schema first" }),
      entry("b2", { title: "Then the API" }),
      entry("c2", { title: "Then the UI" }),
    ]);
    expect(
      keepWorkProposalEdits(followWorkProposal(mine, reworded)!).entries.map((each) => [
        each.title,
        each.body,
        each.selected,
      ]),
    ).toEqual([
      ["Schema first", "Body a2", true],
      ["Then the API", "Body b2", false],
      ["Then the UI", "My c body", true],
    ]);

    // c became two entries: the titles that still match carry their edits, and the parts of c,
    // which nothing ties to the owner's c, arrive as the agent wrote them.
    const split = proposal(2, [
      entry("a2", { title: "Title a" }),
      entry("b2", { title: "Title b" }),
      entry("c2", { title: "C, part one" }),
      entry("c3", { title: "C, part two" }),
    ]);
    expect(
      keepWorkProposalEdits(followWorkProposal(mine, split)!).entries.map((each) => [
        each.title,
        each.body,
        each.selected,
      ]),
    ).toEqual([
      ["Title a", "Body a2", true],
      ["Title b", "Body b2", false],
      ["C, part one", "Body c2", true],
      ["C, part two", "Body c3", true],
    ]);
  });

  it("keeps the owner's order and removals, with new entries after", () => {
    const moved = removeWorkProposalEntry(
      moveWorkProposalEntry(workProposalDraft(P0), id("c"), -1),
      id("a"),
    );
    const next = proposal(1, [...P0.entries, entry("d")]);
    const kept = keepWorkProposalEdits(followWorkProposal(moved, next)!);
    expect(kept.entries.map((each) => each.id)).toEqual(["c", "b", "d"]);
    expect(kept.entries[1]!.after).toEqual([]);
  });

  it("lets Create run over edits that save, and holds it over edits that do not", () => {
    const draft = workProposalDraft(P0);
    expect(workProposalCreateReady(draft)).toBe(true);
    const edited = editWorkProposalEntry(draft, id("a"), { title: "Renamed" });
    expect(workProposalDraftState(edited)).toBe("edited");
    expect(workProposalToCreate(edited)).toBe(3);
    expect(workProposalCreateReady(edited)).toBe(true);
    expect(workProposalCreateReady(editWorkProposalEntry(draft, id("a"), { title: " " }))).toBe(
      false,
    );
  });

  it("settles a write: success starts over from its answer, stale is flagged", () => {
    const edited = editWorkProposalEntry(workProposalDraft(P0), id("a"), { title: "Mine" });
    const saved = proposal(1, [entry("a", { title: "Mine" }), ...P0.entries.slice(1)]);
    expect(settleWorkProposalWrite(edited, { proposal: saved, stale: false })).toStrictEqual(
      workProposalDraft(saved),
    );
    const other = proposal(1, [entry("a", { title: "Theirs" }), ...P0.entries.slice(1)]);
    const stale = settleWorkProposalWrite(edited, { proposal: other, stale: true })!;
    expect(stale.current).toBe(other);
    expect(stale.entries).toStrictEqual(edited.entries);
  });

  it("starts fresh for another proposal and empties without one", () => {
    const edited = editWorkProposalEntry(workProposalDraft(P0), id("a"), { title: "Mine" });
    const another = proposal(0, [entry("z")], { id: WorkProposalId.make("p2") });
    expect(followWorkProposal(edited, another)).toStrictEqual(workProposalDraft(another));
    expect(followWorkProposal(edited, null)).toBeNull();
  });
});

describe("the save input", () => {
  it("carries selection, order, dependency and field edits at the base revision", () => {
    let draft = workProposalDraft(P0);
    draft = selectWorkProposalEntry(draft, id("c"), false);
    draft = moveWorkProposalEntry(draft, id("c"), -1);
    draft = toggleWorkProposalAfter(draft, id("c"), id("a"));
    draft = toggleWorkProposalAfter(draft, id("b"), id("a"));
    draft = editWorkProposalEntry(draft, id("a"), { title: "  Renamed  ", type: " Story " });
    const save = workProposalSave(draft);
    expect(save).toStrictEqual({
      _tag: "Save",
      input: {
        proposalId: P0.id,
        expectedRevision: 0,
        entries: [
          {
            id: id("a"),
            title: "Renamed",
            body: "Body a",
            type: "Story",
            after: [],
            selected: true,
          },
          { id: id("c"), title: "Title c", body: "Body c", after: [id("a")], selected: false },
          { id: id("b"), title: "Title b", body: "Body b", after: [], selected: true },
        ],
      },
    });
  });

  it("drops a removed entry and the dependencies on it, but never a created one", () => {
    const withItem = proposal(0, [
      entry("a", { outcome: created("PROJ-1") }),
      ...P0.entries.slice(1),
    ]);
    const draft = workProposalDraft(withItem);
    expect(removeWorkProposalEntry(draft, id("a"))).toBe(draft);
    const removed = removeWorkProposalEntry(workProposalDraft(P0), id("a"));
    expect(removed.entries.map((each) => [each.id, each.after])).toEqual([
      ["b", []],
      ["c", []],
    ]);
  });

  it("refuses a blank title and a dependency that would close a cycle", () => {
    const blank = editWorkProposalEntry(workProposalDraft(P0), id("c"), { title: "  " });
    expect(workProposalSave(blank)).toStrictEqual({
      _tag: "Invalid",
      message: "Item 3 needs a title.",
    });
    const draft = workProposalDraft(P0);
    expect(workProposalAfterChoices(draft, id("a"))).toEqual([id("c")]);
    expect(toggleWorkProposalAfter(draft, id("a"), id("b"))).toStrictEqual(draft);
  });

  it("sends an edited estimate trimmed, an emptied one as cleared, and an untouched one as is", () => {
    const base = proposal(0, [
      entry("a", { estimate: "2h" }),
      entry("b", { estimate: "4h" }),
      entry("c"),
      entry("d", { estimate: "1w" }),
    ]);
    let draft = editWorkProposalEntry(workProposalDraft(base), id("a"), { estimate: " 1d 4h " });
    draft = editWorkProposalEntry(draft, id("b"), { estimate: "  " });
    expect("estimate" in draft.entries[1]!).toBe(false);
    expect(workProposalDraftState(draft)).toBe("edited");
    const save = workProposalSave(draft);
    expect(save._tag === "Save" && save.input.entries.map((each) => each.estimate)).toEqual([
      "1d 4h",
      null,
      undefined,
      "1w",
    ]);
    expect(save._tag === "Save" && "estimate" in save.input.entries[2]!).toBe(false);
  });

  it("refuses an estimate not in the tracker's form", () => {
    const draft = editWorkProposalEntry(
      workProposalDraft(proposal(0, [entry("a"), entry("b")])),
      id("b"),
      { estimate: "4h 1d" },
    );
    expect(workProposalSave(draft)).toStrictEqual({
      _tag: "Invalid",
      message:
        "Item 2's estimate must be weeks, days, hours and minutes, largest first, such as 1d 4h.",
    });
    expect(workProposalEstimateValid("4h 1d")).toBe(false);
    expect(workProposalEstimateValid("1d 4h")).toBe(true);
    expect(workProposalEstimateValid("")).toBe(true);
  });

  it("clears a type set blank", () => {
    const typed = workProposalDraft(proposal(0, [entry("a", { type: "Story" })]));
    const cleared = editWorkProposalEntry(typed, id("a"), { type: "" });
    expect("type" in cleared.entries[0]!).toBe(false);
  });
});

describe("rows", () => {
  it("say what the last create did: created, failed, or not tried after a failed one", () => {
    const tried = proposal(3, [
      entry("a", { outcome: created("PROJ-7") }),
      entry("b", { outcome: { type: "failed", message: "Jira refused the type." } }),
      entry("c", {
        after: [id("b"), id("a")],
        outcome: { type: "failed", message: 'Not tried: it comes after "Title b".' },
      }),
      entry("d", { selected: false }),
    ]);
    const rows = workProposalRows(workProposalDraft(tried));
    expect(rows.map((row) => [row.position, row.after, row.state])).toEqual([
      [1, [], { _tag: "created", ref: { sourceId, itemId: "PROJ-7" }, key: "PROJ-7", url: null }],
      [2, [], { _tag: "failed", message: "Jira refused the type." }],
      [3, [1, 2], { _tag: "notTried", dependency: 2 }],
      [4, [], { _tag: "pending" }],
    ]);
    // A failed row stays selected for another try; the created one is not counted.
    expect(workProposalToCreate(workProposalDraft(tried))).toBe(2);
    expect(workProposalCloseNeedsConfirm(tried)).toBe(true);
  });

  it("show a closed proposal only when this session's create made every item", () => {
    const done = proposal(4, [entry("a", { outcome: created("PROJ-1") })], { state: "closed" });
    expect(workProposalShown(done, null)).toBeNull();
    expect(workProposalShown(done, done.id)).toBe(done);
    expect(workProposalShown(proposal(4, done.entries, { state: "closed" }), null)).toBeNull();
    expect(workProposalShown(P0, null)).toBe(P0);
    expect(workProposalShown(null, P0.id)).toBeNull();
    expect(workProposalCloseNeedsConfirm(done)).toBe(false);
  });

  it("label the card", () => {
    expect(workProposalHeading(7)).toBe("Proposed items · 7");
    expect(workProposalAfterLabel([1, 2])).toBe("after 1, 2");
    expect(workProposalAfterLabel([])).toBeNull();
    expect(workProposalCreateLabel(3)).toBe("Create 3");
    expect(workProposalCreatedLabel(1)).toBe("1 item created");
    expect(workProposalCreatedLabel(4)).toBe("4 items created");
    expect(workProposalNotTriedLabel(2)).toBe("Not tried: item 2 was not created.");
  });

  it("never offer Create 0: with nothing left to create the button says so", () => {
    expect(workProposalCreateLabel(0)).toBe("Nothing selected");
    expect(workProposalCreateLabel(3)).toBe("Create 3");
  });

  it("give each row one line: position, title, type, estimate, dependencies and the created key", () => {
    const rows = workProposalRows(
      workProposalDraft(
        proposal(1, [
          entry("a", { type: "Story", estimate: "1d 4h", outcome: created("PROJ-4") }),
          entry("b", { after: [id("a")] }),
        ]),
      ),
    );
    expect(workProposalRowLine(rows[0]!)).toEqual({
      position: 1,
      title: "Title a",
      type: "Story",
      estimate: "1d 4h",
      after: null,
      key: "PROJ-4",
    });
    expect(workProposalRowLine(rows[1]!)).toEqual({
      position: 2,
      title: "Title b",
      type: null,
      estimate: null,
      after: "after 1",
      key: null,
    });
  });
});

describe("the item panel", () => {
  const rows = workProposalRows(workProposalDraft(P0));

  it("steps to the previous and next items and stops at the ends", () => {
    expect(workProposalNeighbors(rows, id("a"))).toEqual({
      position: 1,
      count: 3,
      previous: null,
      next: id("b"),
    });
    expect(workProposalNeighbors(rows, id("b"))).toMatchObject({
      previous: id("a"),
      next: id("c"),
    });
    expect(workProposalNeighbors(rows, id("c"))).toMatchObject({
      position: 3,
      previous: id("b"),
      next: null,
    });
    expect(workProposalNeighbors(rows, id("gone"))).toBeNull();
  });

  it("titles its tab and places the item", () => {
    expect(workProposalItemTitle(4)).toBe("Proposed item 4");
    expect(workProposalPositionLabel(2, 7)).toBe("2 of 7");
  });
});

describe("Ask for changes", () => {
  it("lists positions, titles, selection, created keys and the owner's edits", () => {
    const tried = proposal(1, [
      entry("a", { outcome: created("PROJ-7") }),
      entry("b", { after: [id("a")] }),
      entry("c", { type: "Story" }),
      entry("d"),
    ]);
    let draft = workProposalDraft(tried);
    draft = editWorkProposalEntry(draft, id("b"), { title: "Better b", body: "New" });
    draft = selectWorkProposalEntry(draft, id("c"), false);
    draft = moveWorkProposalEntry(draft, id("c"), -1);
    draft = removeWorkProposalEntry(draft, id("d"));
    expect(workProposalChangeRequest(draft)).toBe(
      [
        "Please revise the proposed items and propose them again. My current list ([x] selected, [ ] left out, [KEY] already created):",
        "1. [PROJ-7] Title a",
        "2. [ ] Title c · type Story · I changed: moved from 3",
        "3. [x] Better b · after 1 · I changed: title, description, moved from 2",
        "I removed: Title d",
        "What to change:",
      ].join("\n"),
    );
  });

  describe("with saved prompts and a note", () => {
    const edited = () => {
      let draft = workProposalDraft(proposal(1, [entry("a"), entry("b"), entry("c")]));
      draft = editWorkProposalEntry(draft, id("a"), { title: "Better a" });
      return removeWorkProposalEntry(draft, id("c"));
    };
    const list = [
      "Please revise the proposed items and propose them again. My current list ([x] selected, [ ] left out, [KEY] already created):",
      "1. [x] Better a · I changed: title",
      "2. [x] Title b",
      "I removed: Title c",
      "What to change:",
    ].join("\n");
    const prompts: Record<string, string> = {
      migration: "Add the database migration.",
      style: "Follow the code style guide.",
      contract: "Keep the contract we agreed on.",
    };
    const pick = (ids: ReadonlyArray<string>) =>
      ids.reduce<ReadonlyArray<string>>(toggleWorkProposalChangePick, []);
    const texts = (ids: ReadonlyArray<string>) => ids.map((each) => prompts[each]!);

    it("stacks the picked prompts in pick order, each its own paragraph, then the note", () => {
      const picked = pick(["style", "migration"]);
      expect(picked).toEqual(["style", "migration"]);
      expect(workProposalChangeMessage(edited(), texts(picked), "  Split item 2.  ")).toBe(
        [list, "Follow the code style guide.", "Add the database migration.", "Split item 2."].join(
          "\n\n",
        ),
      );
    });

    it("drops a prompt turned off and puts one turned on again at the end", () => {
      const off = pick(["migration", "style", "contract", "migration"]);
      expect(off).toEqual(["style", "contract"]);
      const again = toggleWorkProposalChangePick(off, "migration");
      expect(again).toEqual(["style", "contract", "migration"]);
      expect(workProposalChangeMessage(edited(), texts(again), "")).toBe(
        [
          list,
          "Follow the code style guide.",
          "Keep the contract we agreed on.",
          "Add the database migration.",
        ].join("\n\n"),
      );
    });

    it("sends the note alone or the prompts alone", () => {
      expect(workProposalChangeMessage(edited(), [], "Merge items 1 and 2.")).toBe(
        `${list}\n\nMerge items 1 and 2.`,
      );
      expect(workProposalChangeMessage(edited(), texts(pick(["contract"])), "   ")).toBe(
        `${list}\n\nKeep the contract we agreed on.`,
      );
    });

    it("refuses a request with no prompt and no text", () => {
      expect(workProposalChangeMessage(edited(), [], "")).toBeNull();
      expect(workProposalChangeMessage(edited(), [], " \n ")).toBeNull();
    });

    it("keeps the owner's card edits in the list part", () => {
      const message = workProposalChangeMessage(edited(), [], "Note")!;
      expect(message).toContain("I changed: title");
      expect(message).toContain("I removed: Title c");
    });
  });
});
