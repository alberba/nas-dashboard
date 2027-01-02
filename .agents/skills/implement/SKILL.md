---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it (and its spec, if any) from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Follow the repo's testing standards: they decide which behaviour deserves a test and at what level. For each one, write the test at the highest existing public interface, see it fail because the behaviour is missing, then write the code. Take expected values from the spec or a worked example, not from the code's own calculation. Ask about where to test only when the work adds or changes a public interface that the spec leaves open.

Run typechecking and the affected test files regularly, the way the repo's testing docs say. At the end, run the full test suite once, unless the repo leaves it to CI.

Once done, commit your work to the current branch.

Then call the Skill tool with "code-review" to review all commits made in this session. Commit any fixes on top.
