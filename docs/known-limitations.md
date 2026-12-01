# Known limitations

The limits in 0.5 that you can notice, what you see, and what to do about each. Pages that
describe a feature list their own limits too: [Graphs](graphs.md#known-limitations),
[The dashboard](ui.md) and [Features](features.md). The items marked as planned are
planned for 0.5.x; this page gives no dates.

## Flows of about 10,000 tasks can crash the flow page

The Flow page draws every task of a flow in the Timeline and the diagram. For a flow of about
10,000 tasks, the browser tab can run out of resources and crash. Flows of 5,000 or more tasks
in a chain no longer fail with a stack error and lay out up to 20,000 tasks, but the drawing
cost still grows with the number of tasks.

Workaround: open the tasks of the flow in [Executions](ui.md#executions), where the table draws
only the rows on screen. Planned for 0.5.x: a virtualized Timeline and a windowed diagram.

## Eviction can hold the store lock for seconds at a high `max_nodes`

When the store is full, it evicts the oldest tasks down to 90% of `max_nodes` (see
[Event retention](retention.md)), and eviction holds the store lock for the whole store. The
hold is about 0.6 s at a `max_nodes` of 30,000 and about 2.5 s at 100,000, measured on a 2-vCPU
host. While it runs, event intake and the requests that read the store wait. It repeats each time
about 10% new tasks arrive.

Workaround: keep `max_nodes` at the default of 10,000, or raise it only as far as you need.
Planned for 0.5.x: bounded eviction holds.

## A task with a long retry history slows intake when its final event arrives first

When the final event of a task (such as `SUCCESS`) arrives before the events of its earlier
attempts, each following event rescans and sorts all the events of that task to read its runtime.
A task with about 2,003 events took about 4.8 s to take in, measured on the 0.4 code.

Planned for 0.5.x: an incremental runtime scan.

## Lost inspect replies on idle solo workers

A solo-pool worker can lose a reply to `inspect` even when it is idle. About 5% of inspects lose
the `registered()` reply, so a task that no worker registers can be missed by one check of the
unregistered rule, and shows up at the next. The `no_workers_online` item needs two unanswered
`stats()` calls in a row, so one lost reply doesn't raise it, but two in a row from the only
worker can. See [No workers online](features.md#no-workers-online).

Workaround: an answer to `inspect`, or an event from the worker, ends the item.

## The graph list holds the store lock for the whole store with `from_date`

`GET /api/graphs` with `from_date` (a Flows link with an explicit date, or a script) scans every
flow under one store lock hold. One run measured 167 ms at 100,000 one-task flows. Event intake
waits for that time on each such request.

Workaround: none. Open the Flows page without `from_date` where you can.

## The unfiltered graph list hold grows with the number of roots

The unfiltered `GET /api/graphs` copies its root lists under the store lock, and the copy grows
with the number of roots. It measured about 18 to 24 ms at 100,000 roots. The page, the Flows
list, reads it as you scroll and on live updates.

## Intake into a group with chained members stays slow

Adding the members of a group is fast when members have no chain links. When many members of
one group also have chain links and arrive one at a time, intake stays slow: a group of 1,000
members with 100 of them chained took about 26 s in a benchmark. It needs Celery 5.2
`chain(group, ...)` or `task.replace()` into a group with chained members. See
[Graphs](graphs.md#known-limitations) for how those flows are drawn.

## A replayed `worker_ready` can revive a stopped worker process

When the broker delivers a `worker_ready` for a process again after the server recorded that
process's shutdown, the replay can bring the stopped process back online. It needs a duplicate
delivery of the event. Planned for 0.5.x.
See [Workers and registry inspect](features.md#workers-and-registry-inspect).

## A node can be listed under two synthetic roots

While events of a flow arrive, a task listed under both a group and a chord counts for only one of
them in the flow summary. A node that moves between flows during a read (for example with
`replace()`) can be missed or counted in two rows of one `GET /api/graphs` response. The next read
and the final graph are correct.

## The first similar-name check after a change can take seconds

The `similar_name` hint on an unregistered task is reused while the unregistered name stays
unregistered and the set of registered names doesn't change. The first check after the set of
registered names changes, or one that sees a new unregistered name, scores every candidate. With 500
unregistered and 2,000 registered names it took about 17 s once. Each later check took about 2 ms.

Planned for 0.5.x: a candidate index.

## `celery.chord_unlock` is excluded from chord member counts by name

The member count in a chord's title ("Chord of 12 fetch") doesn't count tasks named
`celery.chord_unlock`. The rule reads the name only, so a task of your own with that name is also
left out.
