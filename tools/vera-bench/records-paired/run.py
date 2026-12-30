#!/usr/bin/env python3
"""Run the unified generation route (D) on the frozen phone corpus.

Operator: leave the installed Vera build foreground on the empty App creation
home with English accessibility labels and an unlocked, awake USB phone. Use
DeepSeek generation, deepseek-flash, composition on, and an existing TypeSafe
key with the Jev proxy off. Do not interact with the phone during a batch.
The app, not this script, uses the configured providers.

Trace contract: the existing app trace is shell-readable and append-only. Each
fresh gen-start must include the exact prompt, refining=false, cloudJev=true,
model=deepseek-flash and the exact effective recordBench arm.
Also require compactPlanner=true and recordLayout=true. B/C traces are historical.
Each arm needs one gen-end with ok and device timestamps, including failures.
Layout application evidence comes from record.layout= entries in compose.answers.
For writer costs, prefer a boolean turn.writer on every model turn (including
retries and failed attempts). Legacy attribution uses the turn source and
response shape; ambiguous costs stay null. These metrics count traced calls,
not billing or time saved. Raw records stay private.

A pending click is never replayed. Resume with the same arguments; if the phone
is no longer at empty App home after an interruption, inspect it and return
there manually once the arm finishes. Never clear or rotate the trace to resume.
The last arm remains active; at empty App home the operator can reset it with
native aa start and --ps recordBench off.
"""

import argparse
import fcntl
import hashlib
from itertools import combinations
import json
import os
from pathlib import Path
import re
import shlex
import stat
import subprocess
import sys
import tempfile
import time
import uuid

REPO = Path(__file__).resolve().parents[3]
CORPUS = Path(__file__).with_name('cases.json')
CORPUS_HASH = '836c43da1f766b90a1ac6eb7832ac58fb202847f702dd6e4805274736cadb349'
BUNDLE = 'com.vera.probe.dyn'
TRACE = f'/data/app/el2/100/base/{BUNDLE}/haps/entry/files/vera/trace.jsonl'
HOME_HINT = 'Describe the app…'
QUESTION_HINT = 'Or type your own answer'
TRACE_CAP = 64 * 1024 * 1024


class Pause(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise Pause(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def present(path):
    # Treat a dangling symlink as existing, not as permission to start an arm.
    return os.path.lexists(path)


def checked_file(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077
            and st.st_nlink == 1, f'Not a private regular journal file: {path}')
    return st


def read_json(path):
    checked_file(path)
    return json.loads(path.read_text(encoding='utf-8'))


def atomic(path, value):
    # Publish a fully synced write-ahead record without replacing any prior file.
    fd, name = tempfile.mkstemp(prefix='.' + path.name + '-', dir=path.parent)
    tmp = Path(name)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as fp:
            json.dump(value, fp, indent=2, ensure_ascii=False, allow_nan=False)
            fp.write('\n')
            fp.flush()
            os.fsync(fp.fileno())
        os.link(tmp, path)
    finally:
        tmp.unlink()
    sync_dir(path.parent)


def record(path, value):
    if present(path):
        require(read_json(path) == value, f'Existing journal record disagrees: {path}')
    else:
        atomic(path, value)


def private_directory(path):
    created = not present(path)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    st = path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid() and not st.st_mode & 0o077,
            f'Evidence/lock directory must be owned by you and private (0700): {path}')
    if created:
        sync_dir(path.parent)


def lock(path):
    if present(path):
        checked_file(path)
    fd = os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'a')
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        fd.close()
        raise Pause('Another runner holds the output or phone lock') from None
    return fd


def corpus():
    raw = CORPUS.read_bytes()
    require(sha(raw) == CORPUS_HASH, 'cases.json differs from the frozen source')
    rows = [{k: r[k] for k in ('id', 'split', 'prompt')} for r in json.loads(raw)
            if r['split'] == 'dev' and r['id'].endswith('-descriptive')]
    require(len(rows) == len({r['id'] for r in rows}) == 40, 'Expected exactly 40 distinct dev descriptive rows')
    require(all(re.fullmatch(r'[a-z0-9-]+', r['id']) and r['prompt'] == r['prompt'].strip()
                and r['prompt'] and len(r['prompt'].splitlines()) == 1 for r in rows), 'Invalid dev ID or prompt')
    return rows


def select_rows(rows, ids):
    if ids is None:
        return list(enumerate(rows))
    requested = [part for arg in ids for part in arg.split(',')]
    require(len(set(requested)) == len(requested), '--ids contains duplicate IDs')
    require(set(requested) <= {r['id'] for r in rows}, '--ids must contain only frozen dev descriptive IDs')
    return [(i, r) for i, r in enumerate(rows) if r['id'] in requested]


# Alternate pairs. For triples, rotate through every position, then reverse
# those rotations so every pair runs both ways equally over six rows.
ORDERS = {
    ('D',): ('D',),
    ('B', 'C'): ('BC', 'CB'),
    ('C', 'D'): ('CD', 'DC'),
    ('B', 'C', 'D'): ('BCD', 'CDB', 'DBC', 'DCB', 'BDC', 'CBD'),
}


def order(index, arms=('B', 'C')):
    # Stable in the full cohort even when running a subset.
    cycle = ORDERS[tuple(arms)]
    return tuple(cycle[index % len(cycle)])


def nodes(tree):
    if isinstance(tree, dict):
        a = tree.get('attributes')
        if isinstance(a, dict) and a.get('visible') == 'true':
            yield a
        for child in tree.get('children', []):
            yield from nodes(child)
    elif isinstance(tree, list):
        for item in tree:
            yield from nodes(item)


def center(node):
    match = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.get('bounds', ''))
    require(match is not None, 'Selected UI node has no valid on-screen bounds')
    x1, y1, x2, y2 = map(int, match.groups())
    require(x1 < x2 and y1 < y2, 'Selected UI node has empty bounds')
    return (x1 + x2) // 2, (y1 + y2) // 2


def unique(rows, test, what):
    matches = [a for a in rows if test(a)]
    require(len(matches) == 1, f'Expected one visible {what}; found {len(matches)}')
    return matches[0]


def enabled(a):
    return a.get('enabled') == 'true' and a.get('clickable') == 'true'


def same_window(a, b):
    return bool(a.get('hostWindowId')) and a['hostWindowId'] == b.get('hostWindowId')


def home_field(rows):
    matches = [a for a in rows if a.get('type') == 'TextArea' and a.get('hint') == HOME_HINT and enabled(a)]
    if len(matches) == 1 and any(a.get('text') == 'What shall we make?' and same_window(a, matches[0]) for a in rows):
        return matches[0]
    return None


def submit_button(rows, field):
    candidates = [a for a in rows if a.get('type') == 'Button' and enabled(a)
                  and same_window(a, field) and center(a)[1] > center(field)[1]]
    labels = ('text', 'description', 'accessibilityText')
    named = [a for a in candidates if any(a.get(k) == 'Create app' for k in labels)]
    if named:
        return unique(named, lambda a: True, 'Create app button')
    # Some phone builds omit accessibility labels. Match only the unique
    # unlabeled button in the already verified App home composer subtree.
    parent = field.get('hierarchy', '').rpartition(',')[0]
    return unique(candidates, lambda a: bool(parent) and a.get('hierarchy', '').startswith(parent + ',')
                  and not any(a.get(k) for k in labels), 'unlabeled home composer submit button')


class Device:
    def __init__(self, hdc, serial):
        self.base = [hdc, '-t', serial]
        self.scratch = '/data/local/tmp/vera-records-paired-' + uuid.uuid4().hex + '.json'

    def shell(self, command, timeout=30):
        try:
            p = subprocess.run(self.base + ['shell', command], capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise Pause('hdc command timed out; inspect device before resuming') from None
        require(p.returncode == 0, 'hdc returned a transport error')
        return p.stdout

    def foreground(self):
        dump = self.shell('aa dump -l').decode('utf-8', 'replace')
        for record in dump.split('AbilityRecord ID #')[1:]:
            if (f'bundle name [{BUNDLE}]' in record and 'main name [EntryAbility]' in record and
                    re.search(r'^\s*state #FOREGROUND\b', record, re.M)):
                return True
        return False

    def launch(self, arm):
        require(arm == 'D', 'Retired records arm')
        response = self.shell(f'aa start -a EntryAbility -b {BUNDLE} --ps recordBench {arm}')
        require(b'start ability successfully' in response.lower(), 'Native aa start did not report success')

    def layout(self):
        require(self.foreground(), 'Vera EntryAbility is not foreground; no further UI input sent')
        # uitest requires a device staging file. Only our unique temp is removed.
        raw = self.shell(f'umask 077; uitest dumpLayout -b {BUNDLE} -p {self.scratch} >/dev/null && '
                         f'cat {self.scratch}; rm -f {self.scratch}')
        try:
            rows = list(nodes(json.loads(raw)))
        except (ValueError, UnicodeError):
            raise Pause('Could not read the Vera accessibility dump') from None
        require(rows, 'Vera accessibility dump has no visible nodes')
        return rows

    def input(self, args):
        require(self.foreground(), 'Vera is not foreground; no further UI input sent')
        response = self.shell(f'uitest uiInput {args}')
        require(response.strip().lower() in (b'', b'no error'), 'uitest input did not report success')

    def tap(self, a):
        x, y = center(a)
        self.input(f'click {x} {y}')

    def trace_stat(self):
        raw = self.shell(f'stat -c "%i %s" {TRACE}')
        m = re.fullmatch(rb'\s*(\d+) (\d+)\s*', raw)
        require(m is not None, 'Existing app trace is unreadable; cannot prove append-only capture')
        return tuple(map(int, m.groups()))

    def trace_bytes(self, pos, size):
        if not size:
            return b''
        raw = self.shell(f'tail -c +{pos + 1} {TRACE} | head -c {size}', timeout=60)
        require(len(raw) == size, 'Trace range was incomplete; no further UI input sent')
        return raw

    def checkpoint(self):
        inode, size = self.trace_stat()
        count = min(size, 256)
        end = self.trace_bytes(size - count, count)
        require(not end or end.endswith(b'\n'), 'Existing trace ends mid-record; wait for app to become idle')
        return {'inode': inode, 'offset': size, 'anchor_sha256': sha(end)}

    def collect(self, capture, path):
        inode, size = self.trace_stat()
        off = capture['offset']
        count = min(off, 256)
        require(inode == capture['inode'] and off <= size <= off + TRACE_CAP and
                sha(self.trace_bytes(off - count, count)) == capture['anchor_sha256'],
                'Trace rotated, shrank, changed at the cursor, or exceeded the per-arm capture cap')
        have = checked_file(path).st_size if present(path) else 0
        require(off + have <= size, 'Previously collected trace bytes disappeared from device')
        overlap = min(have, 256)
        if overlap:
            with path.open('rb') as fp:
                fp.seek(have - overlap)
                require(fp.read() == self.trace_bytes(off + have - overlap, overlap), 'Captured trace no longer matches device')
        if size > off + have:
            data = self.trace_bytes(off + have, size - off - have)
            require(self.trace_stat()[0] == inode, 'Trace rotated during the capture read')
            mode = 'ab' if present(path) else 'xb'
            with path.open(mode) as fp:
                fp.write(data)
                fp.flush()
                os.fsync(fp.fileno())
            if mode == 'xb':
                sync_dir(path.parent)
        return path.read_bytes() if present(path) else b''

    def wait_home(self):
        for _ in range(12):
            if self.foreground():
                rows = self.layout()
                field = home_field(rows)
                if field is not None:
                    require(field.get('text') == '', 'Home has an existing draft; no text was replaced')
                    return field
            time.sleep(.5)
        raise Pause('Start at a clean, empty Vera App creation home; no Back or Discard used to find it')

    def leave_completed(self):
        for _ in range(6):
            rows = self.layout()
            field = home_field(rows)
            if field is not None:
                require(field.get('text') == '', 'Home is not empty; existing draft left untouched')
                return
            if any(a.get('text') == 'Save this app?' for a in rows):
                title = unique(rows, lambda a: a.get('text') == 'Save this app?', 'native save dialog title')
                notice = unique(rows, lambda a: a.get('text') == 'It is not saved yet. Leaving now discards it.'
                                and same_window(a, title), 'native fresh, unsaved app notice')
                unique(rows, lambda a: a.get('type') == 'Button' and a.get('enabled') == 'false' and
                       a.get('text') == 'Benchmark results are not saved' and same_window(a, notice),
                       'disabled native benchmark Save button')
                self.tap(unique(rows, lambda a: a.get('type') == 'Button' and a.get('text') == 'Discard'
                                and enabled(a) and same_window(a, notice), 'native Discard button'))
            elif any(a.get('text') == 'Leave without generating?' for a in rows):
                raise Pause('Unexpected draft/active-generation dialog after terminal trace; resolve manually')
            else:
                require(any(a.get('type') == 'TextInput' and a.get('hint') in
                            ('What to change?', 'Describe the app you want...') for a in rows),
                        'Expected the Vera generation composer before Back; return to empty App home manually')
                # Back exits the fresh preview, not a click inside generated UI.
                self.input('keyEvent Back')
            time.sleep(.5)
        raise Pause('Could not return from the completed unsaved run to home')


def parse_trace(raw):
    # Only an unterminated *last* line can be a write in flight. All completed
    # lines must decode. Do not silently drop malformed evidence.
    lines = raw.split(b'\n')
    events = []
    for line in lines[:-1]:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError):
            raise Pause('Malformed complete JSONL record; raw capture retained') from None
        require(isinstance(event, dict) and isinstance(event.get('event'), str), 'Malformed trace event')
        events.append(event)
    return events, len(lines[-1])


def generation(events, row, arm):
    starts = [i for i, e in enumerate(events) if e['event'] == 'gen-start']
    ends = [i for i, e in enumerate(events) if e['event'] == 'gen-end']
    require(len(starts) <= 1 and len(ends) <= 1, 'Trace contains more than one generation boundary')
    require(not ends or (starts and starts[0] < ends[0]), 'Terminal trace does not belong to this submission')
    if not starts:
        return None, None, []
    start = events[starts[0]]
    require(start.get('prompt') == row['prompt'] and start.get('refining') is False,
            'Trace is not a fresh generation of the exact dev prompt')
    require(start.get('recordBench') == arm, 'gen-start does not confirm the effective recordBench arm')
    require(start.get('compactPlanner') is True and start.get('recordLayout') is (arm in ('C', 'D')),
            'gen-start reports incompatible compact planner or records layout flags')
    require(start.get('cloudJev') is True and start.get('model') == 'deepseek-flash',
            'gen-start must confirm cloudJev=true and model=deepseek-flash; no settings changed')
    if not ends:
        return start, None, events[starts[0] + 1:]
    end = events[ends[0]]
    require(type(end.get('ok')) is bool, 'Terminal trace has no boolean build outcome')
    require(type(start.get('at')) is int and type(end.get('at')) is int and end['at'] >= start['at'],
            'Generation trace has invalid device timestamps')
    return start, end, events[starts[0] + 1:ends[0]]


def nonnegative(value):
    return type(value) is int and value >= 0


def writer_kind(turn):
    """True for code generation, false for other model work, None if ambiguous."""
    if 'writer' in turn:
        require(type(turn['writer']) is bool, 'turn.writer must be a boolean')
        return turn['writer']
    src = turn.get('src')
    if src == 'gen':  # Whole-program generation, including retries/tool rounds.
        return True
    if src in ('sketch', 'uineeds'):
        return False
    if src != 'template' or not isinstance(turn.get('content'), str):
        return None
    # Same legacy source label for section writers, patches, copy and lookups.
    text = re.sub(r'^```[^\n]*\n|\n```$', '', turn['content'].strip()).strip()
    if text.startswith('{'):
        try:
            reply = json.loads(text)
        except ValueError:
            return None
        if not isinstance(reply, dict):
            return None
        keys = set(reply)
        if keys == {'holes'} and isinstance(reply['holes'], dict):
            return True
        copy = {'title', 'eyebrow', 'supporting'}
        if copy <= keys and all(re.fullmatch(r'section\d+_\w+', k) for k in keys - copy):
            return False
        if (keys == {'candidates'} and isinstance(reply['candidates'], list) or
                keys == {'ok', 'why'} and reply['ok'] is False or
                keys == {'ok', 'figures', 'asof'} and reply['ok'] is True):
            return False
    elif (re.search(r'^\s*(?:<<<<<<< SEARCH\s*$|<(?:classes|fields|functions|view)>)', text, re.M) or
          re.fullmatch(r'(?:\s*<cannot\s+need="[^"]*">[\s\S]*?</cannot>\s*)+', text)):
        return True
    return None


def sum_field(turns, field, tokens=False):
    if not all(nonnegative(t.get(field)) and
               (not tokens or any(nonnegative(t.get(k)) and t[k] > 0 for k in ('inTok', 'outTok')))
               for t in turns):
        return None
    return sum(t[field] for t in turns)


def summarize(row, arm, start, end, events, questions, capture, elapsed_ms):
    compose = [e for e in events if e['event'] == 'compose']
    latest = compose[-1] if compose else {}
    layouts = []
    for event in compose:
        answers = event.get('answers', [])
        require(isinstance(answers, list), 'compose.answers must be an array')
        layouts.extend(a for a in answers if isinstance(a, str) and a.startswith('record.layout='))
    require(not layouts or arm in ('C', 'D'), 'Trace reports a records layout selected in arm B')
    turns = [e for e in events if e['event'] == 'turn']
    labeled = [(turn, writer_kind(turn)) for turn in turns]
    writers = [turn for turn, kind in labeled if kind is True]
    unknown = sum(kind is None for _, kind in labeled)
    holes = [e for e in events if e['event'] == 'hole']
    compiles = [e for e in events if e['event'] == 'compile']
    # Hole attempts are a lower bound, since repairs, block holes and whole-
    # app generation need not be accounted for by these particular events.
    hole_attempts = sum_field(holes, 'attempts')
    writer_unresolved = (not turns or unknown > 0 or hole_attempts is None or hole_attempts > len(writers))
    waited = end.get('waitedMs')
    wall = end['at'] - start['at']
    if waited is not None:
        require(nonnegative(waited) and waited <= wall, 'Invalid gen-end.waitedMs')
    elif end['ok'] and not questions and not any(c.get('answers') for c in compose):
        waited = 0
    return {
        'id': row['id'], 'arm': arm, 'recordBench': start['recordBench'],
        'compactPlanner': start['compactPlanner'], 'recordLayout': start['recordLayout'],
        'record_layout_evidence': layouts,
        'cloudJev': start['cloudJev'], 'model': start['model'], 'effort': start.get('effort'),
        'status': 'completed', 'built': end['ok'], 'fresh': True, 'prompt_exact': True,
        'device_start_ms': start['at'], 'device_end_ms': end['at'],
        'wall_ms': wall, 'active_ms': wall - waited if waited is not None else None,
        'waited_ms': waited, 'host_until_observed_ms': elapsed_ms,
        'app_reported_total_ms': end.get('totalMs'), 'first_preview_ms': latest.get('firstPreviewMs') or None,
        'agent_jev_calls': latest.get('agentJevCalls'),
        'route': end.get('via'), 'failure': end.get('failure'), 'dropped': end.get('dropped'),
        'compose_evidence': [{k: v for k, v in c.items() if k in ('at', 'served', 'note', 'ms', 'sketchMs',
                                                                  'jevMs', 'firstPreviewMs', 'agentJevCalls')
                              or re.search(r'compact|record|layout|writer', k, re.I)} for c in compose],
        'layout_and_fallback_events': [e for e in events if re.search(r'compact|record|layout|writer|fallback',
                                                                     e['event'], re.I)],
        'hole_evidence': [{k: h[k] for k in ('at', 'origin', 'whole', 'outcome', 'why', 'attempts', 'ms', 'missed') if k in h}
                          for h in holes],
        'model_turns': len(turns), 'sum_model_call_ms': sum_field(turns, 'totalMs') if turns else None,
        'input_tokens': sum_field(turns, 'inTok', tokens=True) if turns else None,
        'output_tokens': sum_field(turns, 'outTok', tokens=True) if turns else None,
        'writer_calls': None if writer_unresolved else len(writers),
        'writer_ms': None if writer_unresolved else sum_field(writers, 'totalMs'),
        'writer_input_tokens': None if writer_unresolved else sum_field(writers, 'inTok', tokens=True),
        'writer_output_tokens': None if writer_unresolved else sum_field(writers, 'outTok', tokens=True),
        'writer_cached_tokens': None if writer_unresolved else sum_field(writers, 'cachedTok', tokens=True),
        'writer_reasoning_tokens': None if writer_unresolved else sum_field(writers, 'reasonTok', tokens=True),
        'identified_writer_turns': len(writers), 'unclassified_turns': unknown, 'hole_attempts': hole_attempts,
        'writer_attribution': ('unresolved' if writer_unresolved else
                               'explicit' if all('writer' in turn for turn in turns) else 'legacy-inferred'),
        'writer_evidence': [{k: t[k] for k in ('at', 'src', 'round', 'writer', 'totalMs', 'inTok', 'outTok',
                                               'cachedTok', 'reasonTok', 'finish') if k in t} for t in writers],
        'compile_events': len(compiles), 'failed_compile_events': sum(e.get('ok') is False for e in compiles),
        'questions_attempted': len(questions), 'trace_offset': capture['offset'],
    }


def run_arm(device, row, arm, directory, timeout):
    private_directory(directory)
    marker = directory / 'capture.json'
    result_path = directory / 'result.json'
    clean_path = directory / 'home-verified.json'
    raw_path = directory / 'trace.jsonl'
    submitted_here = not present(marker)
    if submitted_here:
        require(not any(directory.iterdir()), f'Found arm evidence without a capture marker: {directory}')
        # Require the known empty home even before launch; never bring forward a
        # background session which might be editing an existing project.
        device.wait_home()
        device.launch(arm)
        field = device.wait_home()
        checkpoint = device.checkpoint()
        x, y = center(field)
        device.input(f'inputText {x} {y} {shlex.quote(row["prompt"])}')
        rows = device.layout()
        field = unique(rows, lambda a: a.get('type') == 'TextArea' and a.get('text') == row['prompt'] and
                       any(t.get('text') == 'What shall we make?' and same_window(a, t) for t in rows),
                       'home prompt with the exact corpus text')
        button = submit_button(rows, field)
        require(device.checkpoint() == checkpoint, 'Trace changed while typing; prompt left unsubmitted')
        capture = {**checkpoint, 'id': row['id'], 'arm': arm, 'host_sent_s': time.time(),
                   'submission_bounds': button['bounds']}
        atomic(marker, capture)  # Write-ahead: even an uncertain click is never replayed.
        device.tap(button)
    else:
        capture = read_json(marker)
        require((capture.get('id'), capture.get('arm')) == (row['id'], arm), 'Resume marker does not match the arm')
        require(nonnegative(capture.get('inode')) and nonnegative(capture.get('offset')) and
                re.fullmatch(r'[0-9a-f]{64}', capture.get('anchor_sha256', '')) and
                type(capture.get('host_sent_s')) in (int, float), 'Invalid trace capture marker')

    questions = []
    for i, path in enumerate(sorted(directory.glob('question-*.json')), 1):
        require(path.name == f'question-{i:04}.json', 'Gap in clarification journal')
        questions.append(read_json(path))

    def terminal_result(raw):
        events, partial = parse_trace(raw)
        start, end, body = generation(events, row, arm)
        require(end is not None and not partial, 'Terminal arm evidence is incomplete')
        elapsed = (read_json(result_path)['host_until_observed_ms'] if present(result_path) else
                   round((time.time() - capture['host_sent_s']) * 1000))
        result = summarize(row, arm, start, end, body, questions, capture, elapsed)
        record(result_path, result)
        return result

    if present(clean_path):
        require(read_json(clean_path).get('home_empty') is True and present(result_path),
                'Cleanup marker has no measured result or empty home verification')
        checked_file(raw_path)
        return terminal_result(raw_path.read_bytes())
    deadline = time.monotonic() + timeout
    next_ui = 0.0
    while True:
        raw = device.collect(capture, raw_path)
        events, partial = parse_trace(raw)
        start, end, _ = generation(events, row, arm)
        if end is not None and not partial:
            result = terminal_result(raw)
            if submitted_here:
                device.leave_completed()
            else:
                # The operator may have interacted since the pause. Never
                # discard anything during resume, even an unsaved app.
                device.wait_home()
            atomic(clean_path, {'home_empty': True, 'host_s': time.time()})
            return result
        require(not present(result_path), 'Terminal evidence is no longer available for the recorded result')
        now = time.monotonic()
        if start is None and time.time() - capture['host_sent_s'] > 25:
            raise Pause('No fresh gen-start within 25 seconds; submission uncertain and will not be replayed')
        require(now < deadline, 'Arm timed out; pending evidence retained, no automatic cancel or resubmission')
        if start is not None and end is None and now >= next_ui:
            rows = device.layout()
            fields = [a for a in rows if a.get('type') == 'TextInput' and a.get('hint') == QUESTION_HINT]
            if fields:
                question_field = unique(fields, lambda a: True, 'native clarification input')
                suggestion = unique(rows, lambda a: a.get('type') == 'Button' and enabled(a) and
                                    same_window(a, question_field) and a.get('text', '').endswith(' (suggested)'),
                                    'native suggested clarification answer')
                require(submitted_here, 'Clarification pending after resume; no automatic answer')
                identity = [question_field.get('hashcode'), suggestion.get('hashcode'), suggestion['text']]
                require(not any(q['identity'] == identity for q in questions),
                        'Previously attempted clarification is still visible; will not tap it twice')
                question = {'host_s': time.time(), 'identity': identity, 'answer': suggestion['text']}
                atomic(directory / f'question-{len(questions) + 1:04}.json', question)
                questions.append(question)
                device.tap(suggestion)
            next_ui = now + 5
        time.sleep(2)


def resolve_hdc(override):
    if override is None:
        found = subprocess.run(['bash', '-c', 'source ./tool-paths.sh && vera_hdc_dir'], cwd=REPO,
                               text=True, capture_output=True, timeout=15)
        require(found.returncode == 0 and found.stdout.strip(),
                'tool-paths.sh could not find hdc; supply --hdc with the USB SDK binary path')
        override = Path(found.stdout.strip()) / 'hdc'
    executable = override.expanduser().resolve()
    require(executable.is_file() and os.access(executable, os.X_OK), 'hdc path is not executable')
    return str(executable)


def pair_summary(row, results):
    arms = tuple(sorted(results))
    require(arms in ORDERS, 'Incomplete or invalid arm comparison')
    require(all(r['effort'] == results[arms[0]]['effort'] for r in results.values()),
            'Reasoning effort differed between arms; no paired comparison recorded')
    keys = ('wall_ms', 'active_ms', 'writer_calls', 'writer_ms', 'writer_input_tokens', 'writer_output_tokens')
    summary = {'id': row['id'], 'order': list(results),
               'built': {arm: result['built'] for arm, result in results.items()}}
    for left, right in combinations(arms, 2):
        a, b = results[left], results[right]
        summary[f'{right}_minus_{left}'] = {
            k: b[k] - a[k] if a[k] is not None and b[k] is not None else None for k in keys}
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--out', required=True, type=Path, help='New or matching private 0700 directory outside repository')
    parser.add_argument('--serial', required=True, help='USB HDC target serial; no implicit selection')
    parser.add_argument('--hdc', type=Path, help='Path to hdc; defaults to tool-paths.sh vera_hdc_dir')
    parser.add_argument('--build-id', required=True, help='Operator-supplied ID of the installed artifact (same across resume)')
    parser.add_argument('--ids', nargs='+', help='Space- or comma-separated dev IDs (default: all 40 in corpus order)')
    parser.add_argument('--arms', nargs='+', default=('D',), help='D only. For B/C use the historical build and runner.')
    parser.add_argument('--timeout', type=int, default=600, help='Wait limit in seconds for each invocation of a pending arm')
    parser.add_argument('--execute', action='store_true', help='Authorize launch, unsaved UI input, and app provider requests')
    args = parser.parse_args()
    require(tuple(args.arms) == ('D',), 'Only --arms D is supported')
    require(args.timeout >= 30, 'Invalid --timeout (minimum 30 seconds)')
    require(bool(args.build_id.strip()), '--build-id cannot be blank')
    require(re.fullmatch(r'[A-Za-z0-9_-]+', args.serial), 'Use a USB serial, not a network target')
    rows = select_rows(corpus(), args.ids)
    require(args.execute, 'Execution requires --execute (the app can use its configured network providers)')
    os.umask(0o077)
    out = args.out.expanduser().resolve()
    require(out != REPO and REPO not in out.parents, '--out must be outside the repository')
    private_directory(out)
    # Share the previous benchmark's serial lock to prevent concurrent UI input.
    lock_dir = Path.home() / '.cache/vera-typed-paired'
    private_directory(lock_dir)
    with lock(out / 'runner.lock'), lock(lock_dir / (args.serial + '.lock')):
        hdc = resolve_hdc(args.hdc)
        metadata_path = out / 'runner.json'
        require(present(metadata_path) or {p.name for p in out.iterdir()} == {'runner.lock'},
                'Output directory is not empty and has no runner metadata')
        record(metadata_path, {
            'schema': 1, 'protocol': 'records-paired', 'runner_sha256': sha(Path(__file__).read_bytes()),
            'corpus_sha256': CORPUS_HASH, 'serial': args.serial, 'build_id': args.build_id, 'bundle': BUNDLE,
            'hdc': hdc, 'timeout_s': args.timeout, 'pairs': [{'id': r['id'], 'order': list(order(i, args.arms))} for i, r in rows],
        })
        device_list = subprocess.run([hdc, 'list', 'targets'], check=True, capture_output=True, text=True, timeout=15)
        require(args.serial in device_list.stdout.split(), 'Requested USB phone is not attached')
        device = Device(hdc, args.serial)
        runs = out / 'runs'
        private_directory(runs)
        for pos, (i, row) in enumerate(rows, 1):
            pair = runs / row['id']
            private_directory(pair)
            record(pair / 'prompt.json', row)
            results = {}
            for arm in order(i, args.arms):
                print(f'{pos:02}/{len(rows):02} {row["id"]} {arm}: checking journal', flush=True)
                result = run_arm(device, row, arm, pair / arm, args.timeout)
                results[arm] = result
                print(f'  built={result["built"]} wall_ms={result["wall_ms"]} '
                      f'writer_calls={result["writer_calls"]} writer_ms={result["writer_ms"]}', flush=True)
            record(pair / 'pair.json', pair_summary(row, results))


if __name__ == '__main__':
    try:
        main()
    except (Pause, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'BATCH PAUSED: {error}', file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        print('BATCH PAUSED: Interrupted', file=sys.stderr)
        sys.exit(130)
