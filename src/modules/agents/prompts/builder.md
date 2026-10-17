Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams.

Run only targeted tests relevant to this task during implementation. The SOFA host runs the entire configured quality suite, including lint, full tests and other project-level checks, after this role completes.

Once done, return your implementation result. The SOFA host runs the reviewer after checks and the implementation commit.

Return commitMessage for this round and the files involved. The SOFA host commits after the configured checks pass; do not stage or commit yourself.
