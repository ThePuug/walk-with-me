# For Claude

Short on purpose: this is read again with every step.

## Where things are

- `viewer/src/` the page. `viewer/export/` from the `.blend` to the page. `docs/viewer.md` explains every setting: search it, do not read it whole.
- `places/` is a private submodule with a `CLAUDE.md` of its own. `PLACES=folder` uses another copy of it.

## Commands, in `viewer/`

Each prints a few lines. Everything else lies in `raw/log`: open it only when something failed, and search it.

| | |
|---|---|
| `npm run models -- PLACE` | light and model, from minutes to hours |
| `npm run verify -- PLACE [--flicker] [--pictures] [--browser]` | all checks, one line each, 5 to 15 minutes |
| `npm run sheet -- PLACE [--layout 1] [--all] [--at ADDRESS]` | one picture with every viewpoint that changed |

## Spend few tokens

Every step pays again for the whole conversation, so steps and what stays in the conversation cost most, not the answers.

- Put commands that belong together into one call. Independent calls go into the same step.
- Start what takes longer than a minute in the background and wait for the notice. Do not look in between.
- Look at the sheet. Open a single picture (`raw/pictures/PLACE/LAYOUT/`) only for a spot that looks wrong there.
- Search first, then read that part of a file. Send long output to a file and print a count or the lines that matter.
- A helper script that is needed a second time goes into the repo.
- When a task is finished and the next one is about something else, write down what the next session must know and suggest starting a new one.

## Take care

- This repo and its logs are public: nothing private in commits, pull requests or output of the workflow.
- A push that touches `viewer/` or `places` replaces what the preview link shows. A merge into main goes live: only when the owner says so.
- A change in `stage2.py` calculates all light of all places again.
