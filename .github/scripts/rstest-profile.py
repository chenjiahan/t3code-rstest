# Diagnostic only. Uses copies of the worker bundles on a disposable runner.
import os
import shutil
import sys
from pathlib import Path

keys = sys.argv[1:]
sys.argv = [sys.argv[0], 'web']
script = Path(__file__).with_name('rstest-benchmark.py')
source = script.read_text().split('def measure(')[0]
exec(compile(source, str(script), 'exec'))
CONFIG = script.with_suffix('.mts').resolve()
X = OUT
base=(T3/'node_modules/@rstest/core').resolve()
beta=ROOT/'beta'
if not beta.exists():
    shutil.copytree(base,beta,ignore=shutil.ignore_patterns('node_modules'))
    (beta/'node_modules').symlink_to(base.parent.parent)
VERSIONS['beta']=(beta/'bin/rstest.js','1.0.0-beta.2')
for k in keys:
    key=k.split('-')[0]
    select_variant(key)
    file, = [p for p in (beta/'dist' if key=='beta' else dist).glob('*.js')
             if 'const loadStart = getRealNow();' in p.read_text()]
    original=file.read_text()
    out=X/(k+'.profile')
    out.unlink(missing_ok=True)
    init="""
const __hp=process.getBuiltinModule('node:perf_hooks');
const __fs=process.getBuiltinModule('node:fs');
const __clock=__hp.performance.now.bind(__hp.performance);
const __events=[];
const __obs=new __hp.PerformanceObserver(list=>__events.push(...list.getEntries()));
__obs.observe({entryTypes:['gc']});
let __mp, __cnt=0, __un=0;
function __inflate(data){const t=__clock();__cnt++;try{return inflateRawSync(data)}finally{__un+=__clock()-t}}
function __snap(){const {user,system}=process.cpuUsage();const tc=process.threadCpuUsage();const {heapTotal,heapUsed,external}=process.memoryUsage();return {time:__clock(),thread:(tc.user+tc.system)/1e3,cpu:(user+system)/1e3,heapTotal,heapUsed,external}}
function __flush(path, duration){
__events.push(...__obs.takeRecords());
let maps=Object.values(__mp||{});
let row={path,duration, cnt:__cnt, inflate:__un, maps:maps.length,size:maps.reduce((n,v)=>n+(v?Buffer.byteLength(v):0),0), kind:typeof maps[0], phases:__pts,gc:__events.map(e=>[e.startTime,e.duration,e.detail.kind])}
__fs.appendFileSync(process.env.DIAG_OUT,JSON.stringify(row)+'\\n');
}
const __pts={boot:__snap()};
"""
    s=original.replace('inflateRawSync(content)','__inflate(content)')
    for a,b in [('const loadStart = getRealNow();','__pts.start=__snap();'),
       ('runInPool_sourceMaps = loadedAssets.sourceMaps;', '__pts.assets=__snap();__mp=runInPool_sourceMaps;'),
       ('const loadEnd = getRealNow();','__pts.load=__snap();'),
       ('const results = await runner.runTests(testPath, runnerHooks, api);','__pts.run=__snap();'),
       ('if (void 0 !== loadDuration) runResult.loadDuration = loadDuration;', '__pts.end=__snap();__flush(testPath,runResult.duration);')]:
        assert s.count(a)==1,a
        s=s.replace(a,a+b)
    try:
        file.write_text(init+s)
        cli, expected=VERSIONS[key]
        report=X/(k+'.study.json')
        env=dict(os.environ,BENCH_OUTPUT=str(report),CI='1',DIAG_OUT=str(out))
        env['PATH']=f"{T3 / SCOPE}/node_modules/.bin:{T3}/node_modules/.bin:"+env['PATH']
        cmd=['node',str(cli),'run','-c',str(CONFIG),'--pool','forks','--pool.maxWorkers','4']
        if os.getenv('SMALL'):cmd+=['themePalette.test.ts','incrementalHighlighting.test.ts']
        with open(X/(k+'.study.log'),'w') as f:subprocess.run(cmd,cwd=T3/SCOPE,env=env,stdout=f,stderr=f,check=True)
        data=json.loads(report.read_text())
        print(k,data['summary'],data['durationMs'],len(out.read_text().splitlines()),flush=True)
        assert data['version']==expected and data['status']=='passed' and not data.get('unhandledErrors')
        if not os.getenv('SMALL'):assert len(data['files'])==len(out.read_text().splitlines())==FILES and len(data['tests'])==CASES
        signature = sorted((t['testPath'], t['fullName'], t['status']) for t in data['tests'])
        if k == keys[0]:
            baseline = signature
        assert signature == baseline
    finally:
        file.write_text(original)
        select_variant("main")
