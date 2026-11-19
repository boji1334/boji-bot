/** Fixed, read-only sampler. No file installation, PTY, or browser-supplied command. */
export const GPU_SAMPLER = String.raw`
import json,os,pwd,re,subprocess,time,xml.etree.ElementTree as ET
previous={}
ticks=os.sysconf('SC_CLK_TCK')
def number(value):
    m=re.search(r'-?\d+(?:\.\d+)?',value or '')
    return float(m.group()) if m else None
def text(node,path):return node.findtext(path) or ''
def process(pid,fallback,now):
    result={'pid':pid,'user':None,'command':fallback,'cpuPercent':None,'ramMiB':None,'elapsedSeconds':None,'startTicks':None}
    try:
        root='/proc/'+str(pid)+'/'
        stat=open(root+'stat').read().rsplit(')',1)[1].split()
        start=int(stat[19]);cpu=int(stat[11])+int(stat[12]);key=(pid,start)
        result['startTicks']=start
        old=previous.get(key)
        if old and now>old[0]:result['cpuPercent']=max(0,round((cpu-old[1])/ticks/(now-old[0])*100,1))
        previous[key]=(now,cpu)
        result['elapsedSeconds']=max(0,round(float(open('/proc/uptime').read().split()[0])-start/ticks))
        result['ramMiB']=round(int(stat[21])*os.sysconf('SC_PAGE_SIZE')/1048576,1)
        status=open(root+'status').read();uid=int(re.search(r'^Uid:\s+(\d+)',status,re.M).group(1))
        try:result['user']=pwd.getpwuid(uid).pw_name
        except KeyError:result['user']=str(uid)
        command=open(root+'cmdline','rb').read(16384).replace(b'\0',b' ').decode('utf-8','replace').strip()
        if command:result['command']=command
    except (OSError,ValueError,IndexError,AttributeError):pass
    return result
while True:
    begin=time.monotonic()
    try:
        query=subprocess.run(['nvidia-smi','-q','-x'],capture_output=True,timeout=8,check=True)
        if len(query.stdout)>2097152:raise ValueError('oversize')
        tree=ET.fromstring(query.stdout);now=time.monotonic();details={};gpus=[];active=set()
        for index,g in enumerate(tree.findall('gpu')):
            gpu={'index':index,'uuid':text(g,'uuid'),'name':text(g,'product_name'),'utilization':number(text(g,'utilization/gpu_util')),'memoryUsedMiB':number(text(g,'fb_memory_usage/used')),'memoryTotalMiB':number(text(g,'fb_memory_usage/total')),'temperature':number(text(g,'temperature/gpu_temp')),'fan':number(text(g,'fan_speed')),'powerWatts':number(text(g,'gpu_power_readings/power_draw') or text(g,'power_readings/power_draw')),'powerLimitWatts':number(text(g,'gpu_power_readings/power_limit') or text(g,'power_readings/power_limit')),'processes':[]}
            for p in g.findall('processes/process_info'):
                pid=int(text(p,'pid'))
                if pid not in details:details[pid]=process(pid,text(p,'process_name'),now)
                d=details[pid];active.add((pid,d['startTicks']))
                gpu['processes'].append(dict(d,type=text(p,'type'),memoryMiB=number(text(p,'used_memory'))))
            gpus.append(gpu)
        previous={key:value for key,value in previous.items() if key in active}
        print(json.dumps({'sampledAt':round(time.time()*1000),'hostname':os.uname().nodename,'driverVersion':text(tree,'driver_version'),'gpus':gpus},ensure_ascii=True),flush=True)
    except Exception:
        print(json.dumps({'error':'GPU_QUERY'}),flush=True)
    time.sleep(max(.2,3-(time.monotonic()-begin)))
`;
export const GPU_SAMPLER_COMMAND = "python3 -u -c '" + GPU_SAMPLER.replace(/'/g,"'\\''") + "'";
