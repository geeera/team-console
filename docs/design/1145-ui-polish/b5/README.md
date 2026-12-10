# #1145 B5 — selection, icon badges, phone lanes

Before is `dev` at the branch point, after is `feature/1145-b5-selection`. Both come from the same seeded local
stack. Phone captures are 390 px wide and scaled to 780 px; Mac captures are 1440 px.

| Pair | What to look at |
|---|---|
| `phone-board-pult-dark-*` | T5: the tabs and the selected lane are a raised paper chip, not a near-white slab (F-C3). X5: lanes scroll with their full names, and the selected one stays in view. S7: the tier tiles. S8: the demo-date chip. |
| `phone-board-classic-light-*` | The same in «Классический» light. |
| `phone-settings-team-*` | F-G7: preset labels no longer truncate. The group stacks when the labels don't fit. |
| `phone-task-picker-pult-dark-*` | An open picker shows the same selected chip. |
| `phone-chat-pult-light-*` | X9 / F-E7: the empty chat has a neutral icon, and the composer sits at the bottom. |
| `phone-needs-you-pult-light-*` | F-D3: the banner and nudge icons sit on the first text line. |
| `mac-task-*` | X3: beside the task pane, the board drops to one column. The back button shrinks to its content. |
| `mac-settings-runners-pult-light-*` | S7: the runner card mark is the shared icon badge. |
| `storybook-*` | The kit stories: long segmented values on the phone, the stacked group at 240 px, and the phone lanes in «Пульт» night. |
