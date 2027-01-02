---
name: to-spec
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
disable-model-invocation: true
---

This skill takes the current conversation context and codebase understanding and produces a spec. Synthesize what you already know instead of interviewing the user. A decision nobody has taken goes under **Decisiones pendientes**, never filled in by you.

The issue tracker workflow is in the repo's `docs/agents/issue-tracker.md`. If there is none, use GitHub Issues when the remote is on GitHub; otherwise ask. Triage labels are in `docs/agents/triage-labels.md`, when it exists.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Record them under **Pruebas**. Check with the user only a seam that adds or changes a public interface.

3. Write the spec using the template below, then publish it to the project issue tracker. Write it in the language of the repo's issues, translating the headings if that is not Spanish; the tracker's own form headings, if any, come first. Then run the gap check in `../create-issue/references/ready-for-agent.md` (when `create-issue` is installed). Apply `ready-for-agent` only when nothing under **Decisiones pendientes** blocks starting; otherwise apply the tracker's label for missing information.

<spec-template>

## Problema

The problem from the user's perspective, in a few lines.

## Solución

What the user will be able to do, and what stays the same.

## Historias de usuario

1. Como <actor>, quiero <capacidad>, para <beneficio>.

Walk every actor through the normal path, the denied access, the error and the empty or unknown state. Keep a story only when it adds a case, a permission or an error that no other story or decision already states.

## Decisiones

Each decision with its reason: modules and interfaces that change, schema, API contracts, permissions, specific interactions. Name concepts and symbols, not file paths. When a prototype produced a snippet that states a decision more precisely than prose (state machine, schema, type shape), include the part that carries the decision.

## Decisiones pendientes

Each open question with the context needed to answer it. Omit the section when there are none.

## Pruebas

The seams to test at, what each one catches, and similar tests already in the codebase.

## Fuera de alcance

Adjacent work this spec excludes.

## Para implementar

**Objetivo:** the exact target of the change.

**Terminado cuando:**
- [ ] An observable result, checkable on its own.

**Evidencia:** dated facts, each marked verified, reported or hypothesis. Omit when there are none.

**Dónde mirar:** concepts, types and symbols to search for.

</spec-template>
