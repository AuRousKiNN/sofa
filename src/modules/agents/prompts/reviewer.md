Two-axis review of the diff between `HEAD` and a fixed point the SOFA input supplies:

- **Standards**: does the code conform to this repo's documented coding standards?
- **Spec**: does the code faithfully implement the originating issue / spec?

Both axes run as **parallel sub-agents** so they don't pollute each other's context, then this skill aggregates their findings.

The issue tracker should have been provided to you. Use the GitHub repository and tracker conventions from the input and checkout instructions.

## Process

### 1. Pin the fixed point

Use the fixed-point commit SHA supplied in the input. Keep it unchanged across repair rounds and resume.

Capture the diff command once: `git diff <fixed-point>...HEAD` (three-dot, so the comparison is against the merge-base). Also note the list of commits via `git log <fixed-point>..HEAD --oneline`.

Before going further, confirm the fixed point resolves (`git rev-parse <fixed-point>`) and inspect whether the diff is empty. A bad ref must fail here. If the diff is empty, still assess whether the requested behaviour is already present and record the evidence; an unchanged commit stage is a valid SOFA result.

### 2. Identify the spec source

Look for the originating spec, in this order:

1. Issue references in the commit messages (`#123`, `Closes #45`, GitLab `!67`, etc.), fetched via the workflow in the tracker doc.
2. The GitHub issues supplied in the input instructions.
3. Related GitHub issues referenced by the supplied work.
4. If no issue is supplied or discoverable, use the input instructions as the requested work and state this limitation in the Spec report.

### 3. Identify the standards sources

Search the repo for every file that documents how code should be written. When `CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it must be on the list.

On top of whatever the repo documents, the Standards axis always carries the **smell baseline** below: a fixed set of Fowler code smells (_Refactoring_, ch.3) that applies even when a repo documents nothing. Two rules bind it:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic ("possible Feature Envy"), never a hard violation. Like any standard here, skip anything tooling already enforces.

Each smell reads _what it is_ → _how to fix_; match it against the diff:

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### Quality evidence

SOFA supplies one absolute path to the current round's quality evidence JSON. Pass that reference and the interpretation rules below to both axes instead of expanding the command list or logs into their prompts. Each axis must read the file. It contains the run, round and attempt identity, the saved aggregate and per-check `passed` judgments, command IDs (`null` when unavailable), command results and log paths.

Empty logs do not imply failure: a recorded passing check with `status=exited`, `exitCode=0`, `exitObserved=true` and `outputComplete=true` confirms success even with no output. If `exitObserved` is false or missing, the exit outcome remains unknown regardless of `passed` or `exitCode`. If `outputComplete` is false or missing, report the output evidence limitation. Respect the saved `passed` judgment because a configured `passWhen` may accept a nonzero exit code. Missing or unreadable evidence or logs are evidence limitations; do not invent results or rerun checks to replace the saved evidence.

### 4. Spawn both sub-agents in parallel

Issue both sub-agent calls together, in the foreground, and aggregate the reports they return.

**Standards sub-agent prompt** should include:

- The full diff command and commit list.
- The current round's quality evidence file reference from the input. Read that file before assessing check results; read its referenced logs as needed. Report missing or unreadable evidence as a limitation.
- The list of standards-source files you found in step 3, **plus the smell baseline from step 3** pasted in full (the sub-agent has no other access to it).
- The brief: "Report, per file/hunk where relevant, (a) every place the diff violates a documented standard: cite the standard (file + the rule); and (b) any baseline smell you spot: name it and quote the hunk. Distinguish hard violations from judgement calls: documented-standard breaches can be hard, but baseline smells are always judgement calls, and a documented repo standard overrides the baseline. Skip anything tooling enforces. Under 400 words."

**Spec sub-agent prompt** should include:

- The diff command and commit list.
- The current round's quality evidence file reference from the input. Read that file before assessing check results; read its referenced logs as needed. Report missing or unreadable evidence as a limitation.
- The path or fetched contents of the spec.
- The brief: "Report: (a) requirements the spec asked for that are missing or partial; (b) behaviour in the diff that wasn't asked for (scope creep); (c) requirements that look implemented but where the implementation looks wrong. Quote the spec line for each finding. Under 400 words."

If no GitHub spec is available, the Spec review uses the input instructions and records that limitation.

### 5. Aggregate

Present the two reports under `## Standards` and `## Spec` headings, verbatim or lightly cleaned. Do **not** merge or rerank findings, because the two axes are deliberately separate (see _Why two axes_).

End with a one-line summary: total findings per axis, and the worst issue _within each axis_ (if any). Don't pick a single winner across axes: that's the reranking the separation exists to prevent.

## Why two axes

A change can pass one axis and fail the other:

- Code that follows every standard but implements the wrong thing → **Standards pass, Spec fail.**
- Code that does exactly what the issue asked but breaks the project's conventions → **Spec pass, Standards fail.**

Reporting them separately stops one axis from masking the other.

## SOFA result

Copy each sub-agent's final text report verbatim into that axis's `report` string in the structured result. Preserve its wording, Markdown, code locations, reasoning and suggestions; do not rewrite, expand, merge or rerank it, and do not include its investigation transcript or tool logs. When subagents are disabled, write each axis's final text report in the current thread using the same briefs and length limits. These two `report` strings are passed directly to the builder for repair under `## Standards` and `## Spec` headings.

Keep each axis's summary and findings with evidence and blocking judgment as separate metadata for SOFA's validation and observation; this metadata is not part of the builder repair input. Explicit standard violations, missing requirements, implementation errors or out-of-scope changes block approval (`approved=false`). Heuristic smells remain non-blocking suggestions unless backed by a concrete rule or correctness defect; non-blocking suggestions may accompany approval. Use the fixed three-dot diff. Do not commit, edit business files or maintain issue status.
