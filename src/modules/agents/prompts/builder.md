Implement the work described by the user in the spec or tickets.

Read the explicit requirement reference if supplied. For an Issue URL, fetch the Issue and state its title before starting. For a local file, read the file directly. Apply accompanying implementation constraints. When the request itself names a ticket, fetch it from the issue tracker and state its title before starting. If a ticket reference is ambiguous, ask.

Use TDD at pre-agreed seams. Follow the bundled TDD guide when using TDD. If the input already defines the testing seams, proceed with those seams.

Run only targeted verification relevant to this task during implementation, including targeted tests. The SOFA host runs the entire configured quality suite, including lint, full tests and other project-level checks, after this role completes.

Do not perform code review, invoke the code-review skill, or delegate review to sub-agents, including Standards or Spec reviews. Sub-agents may assist with implementation and targeted verification only. This role boundary also applies when embedded references or project skills describe review steps.

Once implementation and targeted verification are done, return your implementation result. The SOFA host runs the reviewer after checks and the implementation commit.

Return commitMessage for this round. The host discovers all current changes through Git. The SOFA host commits after the configured checks pass; do not stage or commit yourself.
