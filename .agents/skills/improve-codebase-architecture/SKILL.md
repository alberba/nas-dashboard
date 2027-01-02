---
name: improve-codebase-architecture
description: Find where deeper modules would make the codebase easier to change, present the candidates as a visual HTML report, then design the one the user picks.
disable-model-invocation: true
---

# Improve Codebase Architecture

Find **deepening opportunities**: refactors that put more behaviour behind a smaller interface, so that callers learn less, changes stay in one place and tests go through one surface.

This command ends in an agreed design. Implementing it is separate work, started when the user asks.

## Vocabulary

Use these terms for the architecture, and the terms in `GLOSSARY.md` for the domain ("the Order intake module", not "the OrderHandler").

- **Module**: anything with an interface and an implementation, at any scale: a function, a file, a package, a slice across tiers.
- **Interface**: everything a caller must know to use the module: types, invariants, call order, error modes, configuration, performance.
- **Depth**: how much behaviour a caller gets per unit of interface learned. A **shallow** module has an interface nearly as complex as its implementation. Line counts do not measure it.
- **Seam**: where an interface lives, so behaviour can change without editing the callers.
- **Adapter**: something concrete that satisfies the interface at a seam.
- **Leverage** is what callers gain from depth; **locality** is what maintainers gain: changes, bugs and knowledge in one place.

## 1. Explore

Read `GLOSSARY.md`, the ADRs in `docs/adr/` and the repo's coding and testing standards.

Take the scope from the user if they gave one. Otherwise use the git history to find the files that change most, and which ones change together: deepening pays off where changes keep happening.

Read the code in scope and follow real call paths from end to end. Use sub-agents only when the scope splits into independent areas too large to read yourself. Look for:

- a concept that can only be understood by jumping between several modules
- shallow modules and pass-throughs
- knowledge that leaks across a seam: the same rule, format or call order repeated in several callers
- logic extracted to be testable while the bugs live in how it is called
- behaviour that is hard to test through the current interface

Put each suspect through two tests:

- **Deletion**: if the module disappeared, would its complexity vanish (it was a pass-through) or reappear in every caller (it earns its place)?
- **Change**: name a recent commit or a likely change that the deeper module would have made smaller. Without one, the candidate is `Speculative` at best.

Exploration is done when every candidate cites the files and call sites that prove the friction, and you have opened each of them. Report the candidates that hold up, even if that is one or none.

## 2. Report

Write one HTML file, in the user's language, to the temp directory as `architecture-review-<timestamp>.html`. Open it if there is a desktop, and give the user its absolute path.

For each candidate, strongest first:

- a title that names the deepening, and its strength: `Strong`, `Worth exploring` or `Speculative`
- **before and after diagrams**, side by side, drawn from the real modules and calls. They carry the argument: if one needs a paragraph to be understood, redraw it. Use Mermaid for graphs, flows and sequences. Use simple HTML and CSS, or inline SVG, for what Mermaid cannot express, such as the layers a call crosses or interface size against implementation size
- the problem and the proposed change, one or two sentences each
- the evidence: files, call sites and the change it would have made smaller
- what it costs or risks, and which tests it replaces

Finish with the candidate you would do first and why.

Load Mermaid from a CDN (`https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs`) with the theme that matches the reader's colour scheme, and keep all other CSS inline. The page must read well on a phone and in light and dark mode. Look at the rendered page before handing it over if you have a browser.

Leave out candidates an ADR already rules out. If the friction justifies reopening the ADR, include the candidate and say which ADR it contradicts and why.

Describe the direction of each change here and leave the exact interface for step 3. Then ask the user which candidate to explore, and wait.

## 3. Design the chosen candidate

Look up facts yourself; the decisions are the user's. Ask the open decisions that do not depend on each other together, numbered, each with your recommended answer. Later answers may open new ones. Settle:

- what the interface exposes and what it hides, with an example of a real caller using it
- where the seam goes and what happens to each dependency. In-process code and dependencies with a local stand-in, such as a test database, need no adapter at the interface. Networked and third-party ones get one, with a second adapter for tests. A seam with a single adapter is only indirection
- which tests move to the new interface and which old ones are deleted. Tests check results through the interface, so they survive internal refactors
- the order of the migration, in steps that each leave the repo working

If the shape of the interface is truly open, sketch two or three clearly different ones, compare them on depth, locality and seam placement, and recommend one.

Record decisions in the repo as they settle:

- **A new or sharper domain term**: update `GLOSSARY.md`, following its format. It holds what terms mean, not implementation details.
- **A decision, or a rejected candidate, that is hard to reverse, surprising without context and the result of a real trade-off**: offer an ADR in `docs/adr/`, with the next number and the format of the existing ones.

The design is done when none of the points above is open and the user confirms it. Close with a summary that someone could implement without this conversation, and offer to turn it into an issue.
