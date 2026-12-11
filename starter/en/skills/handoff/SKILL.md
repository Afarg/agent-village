---
name: handoff
description: Before resetting the chat (/clear, /compact), saves what was done in this session as a handoff note in .claude/handoff/, so the next session can pick up from it. Use when the user says "write a handoff", "I'm going to reset" or "sum up where we are". When asked to "read the handoff" or "continue from last time", read the newest handoff note.
---

# Session handoff (/handoff)

Lets the next Claude continue this session's work without further explanation.

## Writing
1. File: `.claude/handoff/YYYY-MM-DD_HHmm.md` (current date and time; create the folder if needed).
2. Look back over the whole session and write the following. Only facts you remember; never fill gaps with guesses:

```markdown
# Handoff YYYY-MM-DD HH:mm

## Done
- (implementation, fixes, docs, checks, commits — with hashes if any)

## Decided (by the user)
- (so it is not reopened later)

## In progress / on hold
- (unfinished work, open questions, manual steps the user said they would do)

## Watch out
- (fragile places, uncommitted changes, temporary state)

## Next steps (in recommended order)
1. ...

## Last answer
(the full text of the last answer given to the user in this session — not a summary)
```

3. Tell the user "Handoff saved — you can reset now" and give the file's path.

## Reading
1. Read the newest file in `.claude/handoff/`.
2. Briefly state "In progress / on hold" and "Next steps", and confirm where to start.

## Rules
- Never write secrets (passwords, keys, tokens). Describing a state ("... needs to be reissued") is fine.
- Never delete old handoff notes.
- Whether `.claude/handoff/` goes into git follows the project's rules. If there are none, do not commit it (ask the user whether to add it to `.gitignore`).
