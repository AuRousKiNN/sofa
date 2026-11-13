Review Standards and Spec against the cumulative three-dot diff from the fixed review base to the candidate supplied by SOFA. Review the full scope on every round.

## Coordinator

Verify that the base and candidate resolve to commits. Check whether the cumulative diff is empty using `git diff --quiet <base>...<candidate>` (exit 0 is empty, 1 is nonempty, other statuses are errors). An empty diff still requires checking whether the requested behavior is already present.

Use the execution mode supplied with these instructions. Give each axis the shared instructions below, its own brief, the exact base and candidate, the diff and commit-list commands, the new-commit file-list command if supplied, and the quality evidence path and interpretation rules below. Give Standards the bundled smell baseline path and Spec the requirement source. Leave reading the diff, repository standards, Issue and quality evidence to the axes.

## Both axes

Start with the cumulative diff's file list (`git diff --name-status <base>...<candidate>`), then inspect the relevant files and hunks. The optional new-commit file list helps locate changes in a repair round. The cumulative diff defines the review scope.

Each axis must read the current round's quality evidence JSON. It contains the saved aggregate and per-check `passed` judgments, command IDs (`null` when unavailable), command results and log paths. Start with those summaries and read only the relevant log excerpts.

Empty logs do not imply failure: a recorded passing check with `status=exited`, `exitCode=0`, `exitObserved=true` and `outputComplete=true` confirms success even with no output. If `exitObserved` is false or missing, the exit outcome remains unknown regardless of `passed` or `exitCode`. If `outputComplete` is false or missing, report the output evidence limitation. Respect the saved `passed` judgment because a configured `passWhen` may accept a nonzero exit code. Missing or unreadable evidence or logs are evidence limitations; do not invent results or rerun checks to replace the saved evidence.

## Standards brief

Find the applicable repository standards, including `CODING_STANDARDS.md` and `CONTRIBUTING.md` if present, and read the bundled smell baseline. Report concrete violations with the documented rule and code location. Repository rules override the baseline. Treat smells as heuristics and skip issues tooling already enforces. Read the quality evidence before assessing checks. Keep the report under 400 words.

## Spec brief

Read the explicit requirement reference directly when supplied. It may be an Issue URL or a local file. Read the entire Issue or file and apply any accompanying implementation constraints. If no explicit reference was supplied, look for the originating issue in commit messages, then in the request or related issues. Use the request as the requirements if no Issue is available and report that limitation.

Report missing or partial requirements, scope creep and incorrect implementations, citing the requirement and code evidence. Read the quality evidence before assessing checks. Keep the report under 400 words.

## SOFA result

Copy each axis's final text verbatim into its own `report` string, preserving locations, reasoning and suggestions. Include each axis's summary and findings with evidence and blocking judgments as separate metadata. Documented rule violations, missing requirements, incorrect implementations and scope creep block approval. Heuristic smells are non-blocking unless backed by a concrete rule or correctness defect. Report limitations in the corresponding axis. Do not edit business files, commit or maintain issue status.
