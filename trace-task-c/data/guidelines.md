# Annotator guidelines

> **Placeholder.** The researcher replaces this file (`data/guidelines.md`) with the final guidelines. It is shown on the instructions page and in the Guidelines panel of every item.

## What you are doing

You read short excerpts of a model's reasoning about a problem. The reasoning is already cut into numbered **segments**; each segment is one reasoning operation. For each excerpt you answer a fixed sequence of questions. Some text is revealed only after you answer the first questions, and your earlier answers are then locked: answer from what you can see at that moment.

**Do not use any AI assistant** (chatbots, AI writing or coding assistants, AI search) at any point. Every decision must be your own.

## The three kinds of item

### Doubt items

The highlighted segment was found to voice a doubt.

- A **doubt about earlier content** questions something the reasoning stated before: a value, a step or a claim (*"Wait, is x = 4 really a root?"*). A plain intention to continue (*"Let me now compute the sum"*) is not a doubt.
- The **doubted content** is the one earlier segment the doubt is about. Click a single segment; if several seem involved, choose the one that states the doubted content most directly (and say why in the comment if it matters).
- After you answer, the reasoning that follows is shown. Decide how it **responds** to the doubt:
  - **check**: it verifies the doubted content (recomputes, substitutes, compares);
  - **revision**: it changes the doubted content without checking it first;
  - **abandon**: it drops the approach;
  - **none**: it proceeds as if the doubt had not been raised;
  - **cannot determine**: the text does not let you decide.

### Check items

The model is about to check some earlier content (the **target**, highlighted). You first judge, **before seeing the check**, whether the reasoning so far gives a reason to check it:

- **voiced doubt**: a doubt about the target was expressed;
- **conflicting value**: two results disagree;
- **recent correction**: the target was just corrected;
- **risky step**: the step is error-prone, e.g. a long calculation or an unverified assumption;
- **none**: no reason to check (excludes the others).

Then the check episode (the segments that carry out the check) is shown and you judge whether it really assesses the target, and whether it is **substantive** and **redundant** (below).

### Revision items

The highlighted segment was found to revise something. Two statements were extracted from the reasoning: the **prior claim** that the model rejects and the **revised claim** that it asserts. You judge whether they are faithful to the text, how they are related, and whether each is true. For some items you then judge which later segments depend on the revised content, and which value they use.

## Definitions used in the questions

- **Substantive**: the check performs a verification and reaches a conclusion (*"16 − 20 + 6 = 2, not 0"*), rather than only announcing one (*"Let me verify this… yes, that's right."*).
- **Redundant**: the check repeats an earlier check of the same content, with nothing bearing on that content changed in between.
- **Revision**: a segment that replaces, retracts or qualifies something the model had adopted earlier.
- **Faithful**: the extracted claim states what the reasoning asserted, without adding, dropping or changing content that matters.
- **Contradict**: both claims cannot be true. **Not contradict**: both can be true, e.g. a refinement. **Hedge or unrelated**: the revised claim only hedges or changes the subject.
- **True for this problem**: correct given the problem statement. At this step you may check each claim with any resource: the gold answer, the reference solution, your textbooks and notes, a calculator, Python or web pages, but **no AI assistant or chatbot**. Take the time you need; choose *cannot determine* only if you really cannot decide.
- **Depends on the answer**: a later segment depends on the question if its content would be different under the other value. For each such segment, say whether it uses the **revised** value, the **prior** value, or whether this is **unclear**.

## Working through an item

1. Read the problem and the reasoning shown. Older reasoning may be collapsed behind *Show earlier reasoning*; open it whenever you need it.
2. Answer the questions of the current step. Where a question asks you to click a segment, click exactly one. Number keys choose options; **Enter** moves to the next step.
3. Use **Flag** and the comment box when something is wrong with an item (a broken segment, a claim that makes no sense, a missing context).
4. Your answers are saved automatically after every click. You can close the browser and continue later.
5. If you made a slip on the item you just finished, use **Reopen previous item** once. Reopening is recorded.
