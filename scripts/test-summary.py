import sys
from math import isfinite
from pathlib import Path
from xml.etree import ElementTree


report = Path(sys.argv[1])
if not report.is_file():
    outcome = sys.argv[2] if len(sys.argv) > 2 else ''
    if outcome == 'success':
        print('Tests succeeded, but the expected JUnit report was not produced.')
    elif outcome in ('skipped', 'cancelled'):
        print(f'No JUnit report: the test step was {outcome}.')
    elif outcome == 'failure':
        print('The test step failed before producing a JUnit report.')
    else:
        print('The expected JUnit report was not produced.')
    sys.exit(0)

try:
    root = ElementTree.parse(report).getroot()
except ElementTree.ParseError:
    print('JUnit report is incomplete; see the uploaded artifact.')
    sys.exit(0)

timings = []
for case in root.iter('testcase'):
    if 'time' not in case.attrib or case.find('skipped') is not None:
        continue
    name = ' › '.join(filter(None, (case.get('classname'), case.get('name'))))
    try:
        seconds = float(case.attrib['time'])
    except ValueError:
        continue
    if isfinite(seconds) and seconds >= 0:
        timings.append((seconds, name))

if timings:
    print('### Slowest tests\n\n```text')
    for seconds, name in sorted(timings, reverse=True)[:10]:
        label = ' '.join(name.split()).replace('`', "'")
        print(f'{seconds:8.3f}s  {label}')
    print('```')
