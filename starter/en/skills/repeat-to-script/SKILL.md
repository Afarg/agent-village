---
name: repeat-to-script
description: Use when you notice the same work being repeated in this or earlier sessions (the same sequence of commands, the same checking routine, the same kind of file edit). Turns it into a script in scripts/ or a new skill, so Claude no longer has to work it out or read long output every time, which cuts token use. Also use when the user says "we keep doing the same thing", "automate this", "make this a script" or "make this a skill".
---

# Turn repeated work into a script (/repeat-to-script)

When you notice repeated work, go all the way: **spot → assess → propose → build once approved**. Do not stop at "this could be automated".

## 1. Spot
Look back over this session (and recent notes in `.claude/handoff/` if any) and write down concretely:
- What is repeated (command sequence, checking routine, kind of edit)
- How often (2–3 times or more, or certain to recur)
- What stays the same and what changes each time (can the changing parts be arguments?)

## 2. Assess
Do not build it (or suggest something else) if:
- It is a one-off → a handoff note is enough
- The steps are still changing → wait until they settle
- An existing skill or script already covers it → propose updating that instead (check `.claude/skills/` and `scripts/`)

If it is worth it, choose the **form**:
| Form | Suited to |
|---|---|
| Script (`scripts/<name>.sh` / `.ps1` / `.py` …) | Fixed steps that need no judgment. Print only a short summary (e.g. "12 passed, 1 failed: <name>") |
| Skill (`.claude/skills/<name>/SKILL.md`) | Work that needs some judgment each time. Put the fixed part in a script the skill calls |

Estimate why tokens go down (e.g. "reading the long output of 3 commands each time → one summary line").

## 3. Propose (build nothing before approval)
Tell the user:
1. The repetition you noticed (what, how often)
2. What you would build (script or skill, name, location, one-line usage)
3. The expected savings in effort and tokens
4. That nothing existing overlaps (or which one you would update)

## 4. Build (after approval)
- Script:
  - Start with a comment giving purpose, usage and arguments.
  - Exit non-zero on failure. Keep output short (write details to a log file and print its path).
  - Anything that deletes or overwrites gets a confirmation or `--dry-run`.
  - Use the languages and shells the project already uses (on Windows, check it runs in PowerShell or Git Bash).
- Skill: use the form below. The `description` must say when to use it, with examples of how the user phrases it (it decides whether the skill is picked up automatically).

```markdown
---
name: <kebab-case name>
description: <when to use it. "Also use when the user says ...">
---

# <Title> (/<name>)

## Steps
1. Run `scripts/<name>` (arguments: ...)
2. Read the summary and ...
```

- Run it once to confirm it works.

## 5. Report
- Where the files are and how to use them
- A new skill may only be picked up from the next session (skills are loaded at session start)
- Never put secrets (passwords, keys) in scripts or skills; read them from environment variables if needed
