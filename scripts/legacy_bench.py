"""Run with Python, beautifulsoup4, requests and networkx. No live HTTP."""
import contextlib
import io
import platform
import statistics
import subprocess
import tempfile
import sys
from pathlib import Path
from time import perf_counter_ns
from unittest.mock import patch

import networkx
import requests

base = '438a349ab1f26fe62371fe15b26ce67d60b82b72'
modules = {'util_imp_users': 'imp_users', 'util_largest_community': 'largest_community',
           'util_recommended_networking': 'recommended_networking',
           'util_commit_here': 'commit_here', 'util_similarity_index': 'similarity_index'}
people = ['person' + str(i) for i in range(30)]
outgoing = {'root': people}
stars = {}
for i, name in enumerate(people):
    outgoing[name] = ['root'] + [p for j,p in enumerate(people)
                                 if i != j and (i*17+j*11)%31 < 6]
    stars[name] = ['org/repo' + str((i*37+j*11)%701) for j in range(50)]
incoming = {t: [s for s in outgoing if t in outgoing[s]] for t in outgoing}

def lookup(data):
    def read(user, **kwargs):
        global calls
        calls += 1
        return data[user]
    return read

with tempfile.TemporaryDirectory() as scratch, patch.object(requests,'get',side_effect=AssertionError('network')):
    root = Path(scratch) / 'utils'
    root.mkdir()
    for mod in ['__init__','github_scrape',*modules]:
        (root / (mod+'.py')).write_bytes(subprocess.check_output(
            ['git','show',f'{base}:utils/{mod}.py']))
    sys.path.insert(0, scratch)
    runs=[]
    for mod,name in modules.items():
        module=__import__('utils.'+mod,fromlist=[name])
        module.followers=lookup(incoming)
        module.following=lookup(outgoing)
        module.get_repos=lookup(stars)
        runs.append(getattr(module,name))
    timings=[]
    for i in range(120):
        calls=0
        with contextlib.redirect_stdout(io.StringIO()):
            start=perf_counter_ns()
            results=[fn('root') for fn in runs]
            elapsed=(perf_counter_ns()-start)/1e6
        assert len(results)==5 and calls==250
        if i>=20:
            timings.append(elapsed)
    print(platform.python_version(), 'networkx', networkx.__version__,
          sum(map(len,outgoing.values())), 'directed edges.', calls, 'list lookups.',
          'Median',round(statistics.median(timings),3),'ms, p95',round(sorted(timings)[94],3),'ms')
