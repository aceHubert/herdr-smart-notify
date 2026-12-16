import argparse
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import gateway


class RuntimeSwitch(unittest.IsolatedAsyncioTestCase):
    async def test_dispatch_stops_before_presence_in_mod_mode(self):
        with patch.object(gateway, 'get_config', return_value={'runtime': 'mod'}), \
             patch.object(gateway, 'presence') as presence:
            await gateway.dispatch(gateway.Policy(), True)
            presence.assert_not_called()

    async def test_gateway_parks_and_resumes(self):
        active = dict(runtime='gateway', min_work_seconds=300, completion_ttl_seconds=300, attention_ttl_seconds=0)
        parked = {'runtime': 'mod'}
        snapshots = iter([parked, active, parked])
        started = asyncio.Event()
        cancelled = asyncio.Event()

        async def monitor(hc, policy):
            started.set()
            try:
                await asyncio.Future()
            finally:
                cancelled.set()

        async def dispatch(policy, dry_run):
            await started.wait()

        async def sleep(_):
            if cancelled.is_set():
                raise asyncio.CancelledError

        with patch.object(gateway, 'get_config', side_effect=lambda: next(snapshots)), \
             patch.object(gateway, 'monitor', side_effect=monitor) as m, \
             patch.object(gateway, 'dispatch', side_effect=dispatch), \
             patch.object(gateway.asyncio, 'sleep', side_effect=sleep):
            with self.assertRaises(asyncio.CancelledError):
                await gateway.run(argparse.Namespace(hc='/fake/hc', dry_run=True))
            self.assertEqual(m.call_count, 1)
            self.assertTrue(cancelled.is_set())
