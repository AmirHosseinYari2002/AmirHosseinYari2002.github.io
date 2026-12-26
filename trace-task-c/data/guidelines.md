# Before you start

> **Placeholder.** The researcher replaces this file (`data/guidelines.md`). The part before the first `## doubt 1` heading is the short introduction shown once before the first item. Each section `## <type> <step> · <title>` is the guidance for one step: it opens by itself the first time the annotator reaches that step, and stays available from the **Guidance** button.

You will read short excerpts of a model's reasoning about a problem. The reasoning is already cut into numbered **segments**; each segment is one reasoning operation. There are three kinds of item (doubt, check and revision), and each item is a short sequence of steps.

- **Guidance comes when you need it.** The first time you reach a step, a short explanation of that step opens. After that, the **Guidance** button above the questions shows it again, and **Guidelines** at the top shows all of them.
- **Some text appears only after you answer.** Once you move to the next step, your earlier answers are locked: answer from what you can see at that moment.
- **Your work is saved after every click.** You can close the browser and continue later with your access code.
- Use **Flag** and the comment box when something is wrong with an item (a broken segment, a claim that makes no sense, missing context).
- If you made a slip on the item you just finished, use **Reopen previous item**. Reopening is recorded.
- **Do not use any AI assistant** (chatbots, AI writing or coding assistants, AI search) at any point. Every decision must be your own.

The first items are practice items: after each one you see the expected answers.

## doubt 1 · Is it a doubt, and about what?

Decide from the text of the **highlighted** segment (amber) whether it voices a doubt; many of them do not. The reasoning that follows it is not shown yet.

**Does it voice a doubt about earlier content?** Answer *yes* if it questions something the reasoning stated before (a value, a step or a claim), points out that it conflicts with something, or postpones checking it.

- Doubt: *"Wait, is $x = 4$ really a root?"*, *"Hmm, I'm not sure the sign is right."*
- Not a doubt: stating, computing or recalling a result; correcting a result; a new idea or a plan, even as a question (*"Maybe use symmetry?"*); being stuck in general; announcing a check without naming what is checked (*"Let me double-check"*); a doubt about something that was never stated.

**Which segment is doubted?** Click the **one** earlier segment that states the doubted content. If several seem involved, choose the one that states it most directly, and say why in the comment if it matters. Clicking another segment replaces your choice.

## doubt 2 · How is the doubt answered?

The reasoning that **follows** the doubt is now shown. Decide how it responds to the doubt:

- **check**: it verifies the doubted content (recomputes, substitutes, compares): *"$4^2 - 5\cdot 4 + 6 = 2$, not 0."*
- **revision**: it changes the doubted content without checking it first: *"Actually the roots are 2 and 3."*
- **abandon**: it drops the approach: *"Let me try factoring instead."*
- **none**: it carries on as if the doubt had not been raised.
- **cannot determine**: the text shown does not let you decide.

If the doubt opens a check that verifies the content and reaches a conclusion, that check is the response, even if a change follows later.

For *check*, *revision* and *abandon*, click the **one** following segment that makes up the response (the segment where it happens most clearly).

## doubt 3 · Is the check real, and is it new?

The response is a check. Two questions:

- **Substantive**: does the check actually perform a verification and reach a conclusion (*"$16 - 20 + 6 = 2$, not 0"*), rather than only announce one (*"Let me verify this… yes, that's right."*)? The work may be carried out in the segments right before or after the check. A question without an answer is not a conclusion.
- **Redundant**: does it repeat an earlier check of the same content, with nothing bearing on that content changed in between? Look back at the reasoning before the doubt.

## check 1 · Why check here?

The **target** (blue) is earlier content; the **check episode** (amber) is the part of the reasoning where the model checks something. Both are shown, with the reasoning that leads up to them.

Find the reason, in the reasoning **before** the check, for checking the target at this point. Select every reason that applies:

- **voiced doubt**: a doubt about the target was expressed;
- **conflicting value**: two results disagree;
- **recent correction**: the target was just introduced as a correction or replacement;
- **risky step or important result**: one of these holds: the text itself flags the step as error-prone (*"that's getting messy"*, *"I guessed"*, *"approximately"*); it postponed checking the target (*"I'll verify this later"*); or the target is a candidate final answer or a result that the reasoning says it will build on next. A long calculation is not a reason by itself;
- **none**: nothing in the reasoning gives a reason to check (this excludes the others).

Judge the reason the reasoning gives, not whether the check turned out to be useful.

## check 2 · Does the episode check the target?

- **Does the episode assess the target?** *Yes* if the highlighted episode really tests the target content (recomputes it, substitutes it, compares it with something). *No* if it checks something else or does not check at all; the item then ends.
- **Substantive**: does the check actually perform a verification and reach a conclusion, rather than only announce one? *"$9 - 15 + 6 = 0$ ✓"* is substantive; *"Looks right."* is not. The work may be carried out in the segments right before or after the check. A question without an answer is not a conclusion. Judging whether an attempt was useful (*"that's not helpful"*) is not a verification.

## check 3 · Is it a repeat?

The full earlier reasoning is now shown, with any **earlier checks** of the same content in violet (also listed below the trace).

**Redundant**: does this episode repeat an earlier check of the same content, with nothing bearing on that content changed in between? If the content was changed, or new information appeared since the earlier check, it is not redundant.

## revision 1 · Is it a revision?

The **highlighted** segment was found to revise something. Does it **replace, retract or qualify** something the model had adopted earlier?

- Revision: *"No wait, the roots are 2 and 3, not 1 and 6."*, *"Actually this only holds for $x > 0$."*
- Not a revision: a new step that keeps everything adopted so far, or a repetition of the same value.

## revision 2 · Are the extracted claims right?

Two statements were extracted from the reasoning: the **prior claim** that the model rejects and the **revised claim** that it asserts.

- **Faithful**: the claim states what the reasoning asserted, without adding, dropping or changing content that matters. The prior claim is compared with the reasoning *before* the highlighted segment; the revised claim with the highlighted segment.
- **Relation**:
  - **contradict**: both cannot be true (*roots are 1 and 6* vs *roots are 2 and 3*);
  - **not contradict**: both can be true, e.g. a refinement (*$x$ is positive* vs *$x = 3$*);
  - **hedge or unrelated**: the revised claim only hedges (*"maybe it's 3"*) or changes the subject.

## revision 3 · Is each claim true?

Decide whether each claim is **true for this problem**, i.e. correct given the problem statement.

You may refer to your textbooks and notes, a calculator, Python or web pages. But **make each decision according to your own knowledge**: a resource can help you, it does not decide for you. Do not use any AI assistant or chatbot.

Take the time you need. Choose *cannot determine* only if you really cannot decide.

## revision 4 · What depends on the revision?

The box names the **question on which the two claims differ**, with its value under each claim, and the later reasoning is shown.

- **Is this the question on which the claims differ?** *No* if the question is wrong or misleading.
- **Tick every later segment that uses an answer to this question**: it states an answer, computes with it, or states a result derived from it. Do not tick a segment that only mentions the quantity, plans to work it out, or is about another quantity with the same symbol or number. Tick *None depend on it* if none does.
- For each ticked segment, say which value it uses: the **revised** value, the **prior** value, or **unclear** (it states neither of them as holding, e.g. a third value or only a test of one).
