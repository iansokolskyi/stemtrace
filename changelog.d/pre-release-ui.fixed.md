- `celery.chord_unlock`, Celery's chord poll task, is no longer counted as a member of its chord.
  `member_count` and `member_name` in the `flow` summary of `GET /api/graphs`, and the flow page's
  container title, read "Chord of 3 add" for three `add` headers. The task is still drawn with
  the members and stays visible when the chord is collapsed.
- When the workers list fails to load, the triage panel's Workers view says
  `Couldn't load the workers.` with the reason and **Retry**, instead of an empty panel. A failed
  first load of the task health trends, or of the notice that no workers are online, says so in
  the same form.
- Hovering a long task name shows the full name on every row that opens on a click: the Overview,
  the triage panel, Registry and the Worker page.
- A task that has retried once and waits for its second attempt shows **Retries 1**, not no row.
  Arguments that the worker replaced with `[Filtered]` carry a **Scrubbed** tag.
- The p95 tiles' tooltip for a rise from a 0 ms p95 reads `The earlier p95 was 0ms.`
