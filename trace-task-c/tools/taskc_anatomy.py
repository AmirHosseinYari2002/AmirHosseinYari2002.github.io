#!/usr/bin/env python3
"""`python -m reasoning_anatomy`, with independent judge requests sent in parallel.

reasoning-anatomy 1.8.14 sends the quality measures' requests one after another. At about 15-20 s per Gemini answer,
the ~6,000 requests of Task C would take more than a day. This wrapper changes only WHEN requests are sent:

* inspect-coverage: the pending jobs of a stage are split into TASKC_PARALLEL shards and the package's own
  `execute_stage` runs on every shard at the same time. Jobs are independent (each has its own request files, retry
  state and ledger record), so every prompt, request file and record is the one the package writes on its own.
* inspect-quality, revise-quality, revise-incorporation: the package's `_judge_stage` already supports concurrent
  items ("concurrency changes neither the requests nor the records"); it is called with TASKC_PARALLEL.

All shards share ONE judge client, so the judge configuration's limits hold for the whole process: at most
`max_concurrency` (package default 8) requests in flight and `max_requests_per_minute`. A stop (Ctrl-C, a lost
connection, an authentication error) leaves the run resumable exactly as an interrupted package run.
TASKC_PARALLEL=1 is the package's own behaviour.
"""
import asyncio
import functools
import os
import sys

from reasoning_anatomy import cli, inspect_coverage, inspect_quality, revise_incorporation, revise_quality

PARALLEL = max(1, int(os.environ.get("TASKC_PARALLEL", "8")))


class _Shared:
    """One judge client for every shard; closed once, after all shards."""

    def __init__(self, factory):
        self.factory, self.annotator = factory, None

    def make(self, judge):
        if self.annotator is None:
            self.annotator = _NoClose(self.factory(judge))
        return self.annotator

    async def close(self):
        if self.annotator is not None:
            await self.annotator.inner.aclose()


class _NoClose:
    def __init__(self, inner):
        self.inner = inner

    async def request(self, *args, **kwargs):
        return await self.inner.request(*args, **kwargs)

    async def aclose(self):
        pass


class _ShardLedger:
    """The run's ledger, with pending_units limited to one shard of the stage's pending jobs."""

    def __init__(self, ledger, shard):
        self._ledger, self._shard = ledger, shard

    def pending_units(self, stage):
        return list(self._shard)

    def __getattr__(self, name):
        return getattr(self._ledger, name)


_execute_stage = inspect_coverage.execute_stage


async def execute_stage(ledger, stage, jobs, payloads, judge, factory, budget):
    pending = list(ledger.pending_units(stage))
    if PARALLEL <= 1 or len(pending) <= 1:
        return await _execute_stage(ledger, stage, jobs, payloads, judge, factory, budget)
    shared = _Shared(factory)
    shards = [pending[i::PARALLEL] for i in range(min(PARALLEL, len(pending)))]
    try:
        async with asyncio.TaskGroup() as group:       # the first error stops the other shards
            for shard in shards:
                group.create_task(_execute_stage(_ShardLedger(ledger, shard), stage, jobs, payloads, judge,
                                                 shared.make, budget))
    except BaseExceptionGroup as group_error:          # re-raise the package's own error (e.g. ProviderError)
        raise group_error.exceptions[0]
    finally:
        await shared.close()


inspect_coverage.execute_stage = execute_stage
for module in (inspect_quality, revise_quality, revise_incorporation):
    module._judge_stage = functools.partial(module._judge_stage, concurrency=PARALLEL)

if __name__ == "__main__":
    sys.exit(cli.main(sys.argv[1:]))
