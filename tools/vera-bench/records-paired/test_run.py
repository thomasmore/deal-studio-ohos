"""Offline checks. Run with python3 -B tools/vera-bench/records-paired/test_run.py."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import run


def trace(row, arm, body=(), built=True):
    start = dict(event='gen-start', at=100, prompt=row['prompt'], refining=False,
                 recordBench=arm, compactPlanner=True, recordLayout=arm in ('C', 'D'),
                 model='deepseek-flash', cloudJev=True, effort='high')
    end = dict(event='gen-end', at=250, ok=built)
    if built:
        end['waitedMs'] = 10
    return [start, *body, end]


def jsonl(events):
    return b''.join(json.dumps(event).encode() + b'\n' for event in events)


class FakeDevice(run.Device):
    def __init__(self, row, fail_click=False):
        self.row = row
        self.fail_click = fail_click
        self.arm = None
        self.clicks = 0
        self.launches = 0
        self.cleanup = 0
        self.raw = b'{"event":"existing"}\n'
        self.inode = 1

    def foreground(self):
        return True

    def launch(self, arm):
        self.arm = arm
        self.launches += 1

    def wait_home(self):
        return {'bounds': '[1,1][3,3]'}

    def input(self, args):
        assert args.startswith('inputText 2 2 '), args

    def layout(self):
        return [dict(type='TextArea', text=self.row['prompt'], hostWindowId='1', bounds='[1,1][3,3]'),
                dict(type='Text', text='What shall we make?', hostWindowId='1'),
                dict(type='Button', text='Create app', hostWindowId='1', bounds='[1,4][3,6]',
                     enabled='true', clickable='true')]

    def tap(self, _):
        self.clicks += 1
        self.raw += jsonl(trace(self.row, self.arm, [dict(event='turn', writer=False, totalMs=5)]))
        if self.fail_click:
            self.fail_click = False
            raise run.Pause('Simulated uncertain click')

    def trace_stat(self):
        return self.inode, len(self.raw)

    def trace_bytes(self, pos, size):
        return self.raw[pos:pos + size]

    def leave_completed(self):
        self.cleanup += 1


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(run.os.umask, run.os.umask(0o077))
        self.rows = run.corpus()
        self.row = self.rows[0]

    def test_cohort_and_subset_preserve_order(self):
        selection = run.select_rows(self.rows, [f'{self.rows[1]["id"]},{self.row["id"]}'])
        self.assertEqual(len(self.rows), 40)
        self.assertEqual(selection, list(enumerate(self.rows[:2])))
        self.assertEqual(run.order(selection[0][0]), ('B', 'C'))
        self.assertEqual(run.order(selection[1][0]), ('C', 'B'))
        for invalid in (['not-dev-descriptive'], [self.row['id'], self.row['id']]):
            with self.assertRaises(run.Pause):
                run.select_rows(self.rows, invalid)

    def test_balanced_orders(self):
        for arms in ('BC', 'CD', 'BCD'):
            orders = [run.order(i, arms) for i in range(40)]
            self.assertEqual(len(set(orders[:6])), 6 if arms == 'BCD' else 2)
            for sequence in orders:
                self.assertEqual(sorted(sequence), list(arms))
            for position in zip(*orders):
                counts = [position.count(arm) for arm in arms]
                self.assertLessEqual(max(counts) - min(counts), 1)

    def test_d_launch_and_trace(self):
        device = run.Device('unused', 'USB')
        with patch.object(device, 'shell', return_value=b'start ability successfully') as shell:
            device.launch('D')
            shell.assert_called_once_with(f'aa start -a EntryAbility -b {run.BUNDLE} --ps recordBench D')
        events = trace(self.row, 'D')
        for key, wrong in [('compactPlanner', False), ('recordLayout', False), ('recordBench', 'C')]:
            with self.subTest(key=key), self.assertRaises(run.Pause):
                run.generation([{**events[0], key: wrong}, events[-1]], self.row, 'D')
        evidence = ['record.layout=editable,remaining=0']
        result = self.summarize([dict(event='compose', answers=evidence)], arm='D')
        self.assertEqual(result['record_layout_evidence'], evidence)

    def test_d_deltas_follow_arm_not_execution_order(self):
        results = {arm: self.summarize([], arm) for arm in 'DCB'}
        for arm, wall in zip('BCD', (150, 175, 140)):
            results[arm]['wall_ms'] = wall
        pair = run.pair_summary(self.row, {arm: results[arm] for arm in 'DC'})
        self.assertEqual(set(pair), {'id', 'order', 'built', 'D_minus_C'})
        self.assertEqual(pair['order'], ['D', 'C'])
        self.assertEqual(pair['D_minus_C']['wall_ms'], -35)
        self.assertIsNone(pair['D_minus_C']['writer_calls'])
        triple = run.pair_summary(self.row, results)
        self.assertEqual(triple['D_minus_C'], pair['D_minus_C'])
        self.assertEqual(triple['D_minus_B']['wall_ms'], -10)
        self.assertEqual(triple['C_minus_B']['wall_ms'], 25)
        results['D']['effort'] = 'low'
        with self.assertRaisesRegex(run.Pause, 'Reasoning effort'):
            run.pair_summary(self.row, results)

    def test_gen_start_checks_effective_flags(self):
        events = trace(self.row, 'C')
        for key, wrong in [('compactPlanner', False), ('recordLayout', False), ('recordBench', 'B'),
                           ('prompt', 'changed'), ('refining', True), ('cloudJev', False), ('model', '')]:
            with self.subTest(key=key), self.assertRaises(run.Pause):
                run.generation([{**events[0], key: wrong}, events[-1]], self.row, 'C')
        with self.assertRaises(run.Pause):
            run.generation([events[0], *events], self.row, 'C')

    def summarize(self, body, arm='C', built=True):
        events = trace(self.row, arm, body, built)
        start, end, between = run.generation(events, self.row, arm)
        return run.summarize(self.row, arm, start, end, between, [], {'offset': 0}, 200)

    def test_writer_costs_and_layout_evidence(self):
        body = [dict(event='turn', writer=False, totalMs=22, inTok=90, outTok=20),
                dict(event='turn', writer=True, totalMs=11, inTok=50, outTok=10),
                dict(event='turn', writer=True, totalMs=5, inTok=0, outTok=0),
                dict(event='hole', attempts=2),
                dict(event='compose', answers=['record.layout=editable,remaining=0'])]
        result = self.summarize(body)
        self.assertEqual((result['wall_ms'], result['active_ms']), (150, 140))
        self.assertEqual((result['writer_calls'], result['writer_ms']), (2, 16))
        self.assertIsNone(result['writer_input_tokens'])
        self.assertEqual(result['record_layout_evidence'], ['record.layout=editable,remaining=0'])
        with self.assertRaises(run.Pause):
            self.summarize(body, arm='B')

    def test_legacy_and_missing_writer_evidence(self):
        planner = dict(event='turn', src='sketch', totalMs=12)
        writer = dict(event='turn', src='template', totalMs=10, content='<functions>\n...</functions>')
        valid = self.summarize([planner, writer, dict(event='hole', attempts=1)])
        self.assertEqual(valid['writer_calls'], 1)
        self.assertEqual(valid['writer_attribution'], 'legacy-inferred')
        for body in ([], [planner, dict(event='hole', attempts=1)], [planner, {**writer, 'content': 'oops'}]):
            result = self.summarize(body, built=False)
            self.assertIsNone(result['writer_calls'])
            self.assertIsNone(result['active_ms'])
            self.assertFalse(result['built'])

    def test_complete_and_resume_without_replaying_click(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            device = FakeDevice(self.row, fail_click=True)
            args = (device, self.row, 'B', root / 'B', 30)
            with self.assertRaisesRegex(run.Pause, 'uncertain click'):
                run.run_arm(*args)
            self.assertTrue((root / 'B/capture.json').is_file())
            self.assertFalse((root / 'B/result.json').exists())
            result = run.run_arm(*args)
            self.assertEqual(result, run.run_arm(*args))
            self.assertEqual((device.launches, device.clicks, device.cleanup), (1, 1, 0))
            self.assertTrue((root / 'B/home-verified.json').is_file())
            self.assertTrue(device.raw.startswith(b'{"event":"existing"}\n'))
            next_result = run.run_arm(device, self.row, 'C', root / 'C', 30)
            self.assertEqual((device.launches, device.clicks, device.cleanup), (2, 2, 1))
            pair = run.pair_summary(self.row, {'B': result, 'C': next_result})
            self.assertEqual(pair['C_minus_B']['writer_calls'], 0)

    def test_capture_rotation_and_immutable_records(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / 'marker.json'
            run.atomic(target, {'once': True})
            with self.assertRaises(FileExistsError):
                run.atomic(target, {'once': False})
            self.assertEqual(run.read_json(target), {'once': True})
            device = FakeDevice(self.row)
            capture = device.checkpoint()
            self.assertEqual(device.collect(capture, root / 'trace.jsonl'), b'')
            device.inode += 1
            with self.assertRaisesRegex(run.Pause, 'Trace rotated'):
                device.collect(capture, root / 'trace.jsonl')
            with self.assertRaises(run.Pause):
                run.run_arm(device, self.row, 'B', root, 30)
            self.assertEqual(device.launches, 0)

    def test_cli_arm_schedule_locked_on_resume(self):
        device = FakeDevice(self.row)
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, 'home', return_value=Path(tmp)), \
                patch.object(run, 'resolve_hdc', return_value='fake'), patch.object(run, 'Device', return_value=device), \
                patch.object(run.subprocess, 'run') as command, patch('builtins.print'):
            command.return_value.stdout = 'USB'
            out = Path(tmp) / 'out'
            argv = ['run.py', '--serial', 'USB', '--build-id', 'artifact', '--out', str(out),
                    '--ids', self.row['id'], '--execute']
            for arms in (['B'], ['C'], ['D', 'D'], ['B', 'C', 'D'], ['C', 'D'], ['C', 'X']):
                with patch.object(run.sys, 'argv', argv + ['--arms', *arms]), self.assertRaises(run.Pause):
                    run.main()
            command.assert_not_called()
            with patch.object(run.sys, 'argv', argv + ['--arms', 'D']):
                run.main()
            with patch.object(run.sys, 'argv', argv):
                run.main()
            self.assertEqual(device.clicks, 1)
            self.assertEqual(run.read_json(out / 'runner.json')['pairs'],
                             [{'id': self.row['id'], 'order': ['D']}])
            for flags in (['--timeout', '777'], ['--build-id', 'different']):
                with patch.object(run.sys, 'argv', argv + flags), self.assertRaisesRegex(run.Pause, 'disagrees'):
                    run.main()
            self.assertEqual(command.call_count, 2)
            self.assertEqual(device.clicks, 1)

    def test_cli_no_execute_never_runs_hdc(self):
        argv = ['run.py', '--serial', 'USB', '--build-id', 'artifact', '--out', '/tmp/unused-output']
        with patch.object(run.sys, 'argv', argv), patch.object(run.subprocess, 'run') as command:
            with self.assertRaisesRegex(run.Pause, 'requires --execute'):
                run.main()
            command.assert_not_called()


if __name__ == '__main__':
    unittest.main()
