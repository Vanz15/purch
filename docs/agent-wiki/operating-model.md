# Operating model

One thread plans and reviews (Chief of Staff). One background builder per task writes the code.

| Work | Who |
|---|---|
| Fix of a few obvious lines | Chief of Staff |
| Routine backend or UI task | OpenCode `opencode-go/deepseek-v4.1-flash`, variant `low` |
| New screen or hard layout | Claude `claude-opus-5-5`, effort `low` |

- Every agent, this thread included, runs at low effort. Never medium or higher.
- Builders use the shared checkout. Two run at once only when their files do not overlap.
- Each brief names the files and symbols, the exact change, the tests and the verify command. A builder does not explore the repo.
- Builders do not commit or push. The Chief of Staff reviews the diff first.
- Money, data and login changes are verified again by the Chief of Staff.
- Rules and verify commands are in `AGENTS.md`.
