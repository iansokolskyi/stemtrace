- The dashboard shows every time in UTC: the task page's event history, output and details, the
  triage panel's task and exception views, the worker page, and the Executions date filter (its
  dates and the **Today** preset are UTC days). A panel that shows clock
  times names the zone once beside its title, and a panel that shows one time names it on that
  value. The Executions date filter's **From** and **To** fields say UTC.
- The **+N more** block of a collapsed chord or group, and its row in the flow Timeline, show one
  tag for each state the hidden members are in: the state's icon and a count. A state that no
  hidden member is in has no tag. Tags run most severe first. The Timeline row draws its tags
  after the **+N more** label, never over the plot. The row always draws its most severe tag, then
  as many more as fit (in a narrow label column the word **critical** goes first, then **+N more**
  shortens to **+N**), and the diagram's block draws as many as fit; the Timeline row names every
  state in its accessible name.
- The flow page's title and breadcrumb are the title the Flows list shows ("Chord of 3 add").
- The triage panel pushes the page aside from 1280 px wide, so the Anomalies tile and the chart
  stay clickable. Below 1280 px, and while the panel is expanded, it still covers the page.
- The theme button shows its words ("Dark", "Light") without an icon.
- The anomaly callout shows how long the item has lasted in its own muted line, as **Age** or
  **Oldest** and a duration, instead of after the sentence.
