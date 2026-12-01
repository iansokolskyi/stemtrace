- The page headers of Overview, Executions, Flows, Workers, Registry and Anomalies show only the
  title and controls. The count and time-range sentences beside them are gone, and the time-range
  buttons show "Last hour", "Last 6 hours" and "All runs held" in a tooltip.
- A flow shows its facts as tags (the task count, the failed count and "Callback not run") in
  the Flows list and in the flow page header. Each tag appears only when it applies.
- Counts moved out of sentences. The Executions table shows `200 of 250`, the Anomalies page
  shows `500 of 502`, the side panel's run list shows `40 of 1,204` beside **Show 40 more**, and
  the sidebar badges show the count (capped at `99+`) with the word in a tooltip.
- Overview tiles show the earlier value as a muted label with its value, the change from the
  baseline as `+40%` with the words in a tooltip, and the number of runs behind a p95 as a tag.
- Anomaly rows show labelled facts (**Running**, **Limit**, **Worker**, **Pending**) and the
  age, such as `38m ago`, with the start time in UTC in a tooltip. Headings are the kind of
  anomaly. The one-sentence explanation stays in the callout and the side panel.
- Empty states are short: `No failures`, `No runs`, `No flows`, `No workers`, `No tasks`,
  `No executions`, `No anomalies` and `No results`.
- Filter chips show each state, and each of the **From** and **Until** dates, as its own
  element. Task rows in the side panel show the task ID, group and worker as separate elements.
- `npm run check` in the UI folder now fails on `·`, `•`, `|` or a slash with spaces around it in
  text that reaches the UI. `CONTRIBUTING.md` lists the UI text rules.
