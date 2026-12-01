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

Workaround: none in the flow page. [Executions](ui.md#executions) draws only the rows on
screen, so you can still find the flow's tasks there by task name, task group or time window.
Planned for 0.5.x: a virtualized Timeline and a windowed diagram.

## Eviction can hold the store lock for seconds at a high `max_nodes`

When the store is full, it evicts the oldest tasks down to 90% of `max_nodes` (see
[Event retention](retention.md)), and eviction holds the store lock for the whole store. The
hold is about 0.6 s at a `max_nodes` of 30,000 and about 2.5 s at 100,000, measured on a 2-vCPU
host. While it runs, event intake and the requests that read the store wait. It repeats each time
about 10% new tasks arrive.

Workaround: keep `max_nodes` at the default of 10,000, or raise it only as far as you need.
Planned for 0.5.x: bounded eviction holds.

## A task whose events arrive newest first slows intake

When every event of one task arrives in reverse order, newest first, each event makes the store
recheck the task's identity across all of its events, so intake slows with the square of the
number of events. Intake of one task with 1,000 such events took about 0.4 s, and with 4,000
events about 6 to 7 s, measured on a 2-vCPU host. Event intake and requests that read the store wait
during that time. Events in their usual order, or in a shuffled order, are not affected.

Planned for 0.5.x.

## Lost inspect replies on idle solo workers

A solo-pool worker can lose a reply to `inspect` even when it is idle. About 5% of inspects lose
the `registered()` reply, so a task that no worker registers can be missed by one check of the
unregistered rule, and shows up at the next. The `no_workers_online` item needs two unanswered
`stats()` calls in a row, so one lost reply doesn't raise it, but two in a row from the only
worker can. See [No workers online](features.md#no-workers-online).

Workaround: an answer to `inspect`, or an event from the worker, ends the item.

## Filtering the graph list by task group or tag scans the whole store

`GET /api/graphs` filtered by `task_group` or `tag` walks every task in the store under one store
lock hold, so event intake waits for that walk on each such request. The task lists
(`GET /api/tasks`) filter outside the lock.

Workaround: none. The scan time grows with the number of tasks the store holds (`max_nodes`).

## The graph list recomputes the flow order under one store lock hold

After new events arrive, the next `GET /api/graphs` (the Flows page and the search palette read
it) recomputes the order and times of every flow in one store lock hold: about 0.8 s at
100,000 tasks (100,000 one-task flows of three events each, the first request after a new event, best of 3 on a 2-vCPU host; about 0.55 s with one event each; see
[Graphs](graphs.md#freshness-and-clock-skew)). After each recompute, the next one waits at least
1 s or as long as that recompute took. Any graph-list request also walks each flow added since the
last recompute under the lock. Event intake waits during these holds. Between recomputes, the list
reads the saved order and holds the lock only for short copies.

Workaround: keep `max_nodes` near the default of 10,000 if the Flows page stays open while events
arrive, or if scripts poll `/api/graphs`.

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
