/** Fixed, read-only sampler. No file installation, PTY, or browser-supplied command. */
export const GPU_SAMPLER = String.raw`
import glob,json,os,pwd,re,subprocess,time,xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
previous={}
ticks=os.sysconf('SC_CLK_TCK')
account_uid=os.getuid()
bot_tag=re.compile(rb'(?:^|\0)LC_BOJI_GPU=([a-f0-9]{32})\0')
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
        if uid==account_uid:
            # Export only the validated tag. An unreadable environment still permits account highlighting.
            tag=None
            try:
                with open(root+'environ','rb') as env:
                    tag=bot_tag.search(env.read(262144))
            except OSError:pass
            # A PID may have been recycled while reading /proc.
            if int(open(root+'stat').read().rsplit(')',1)[1].split()[19])==start:
                result['ownAccount']=True
                if tag:result['gpuTag']=tag.group(1).decode('ascii')
    except (OSError,ValueError,IndexError,AttributeError):pass
    return result
def gpu_inventory():
    devices=[]
    for file in sorted(glob.glob('/proc/driver/nvidia/gpus/*/information')):
        try:
            with open(file) as info:
                fields=dict(line.strip().split(':',1) for line in info if ':' in line)
            if fields.get('GPU Excluded','').strip()=='Yes':continue
            uuid=fields['GPU UUID'].strip()
            bus=os.path.basename(os.path.dirname(file))
            devices.append({'index':int(fields['Device Minor']),'uuid':uuid if uuid.startswith('GPU-') else bus,'name':fields['Model'].strip(),'bus':bus})
        except (OSError,KeyError,ValueError):pass
    return devices
def query_gpus(bus=None):
    try:
        command=['nvidia-smi','-q','-x']
        if bus:command.extend(['-i',bus])
        query=subprocess.run(command,capture_output=True,timeout=2.5,check=True)
        if len(query.stdout)<=2097152:return ET.fromstring(query.stdout)
    except (OSError,subprocess.SubprocessError,ET.ParseError):pass
    return None
def unavailable_gpu(device):
    return dict(index=device['index'],uuid=device['uuid'],name=device['name'],unavailable=True,
                utilization=None,memoryUsedMiB=None,memoryTotalMiB=None,temperature=None,
                fan=None,powerWatts=None,powerLimitWatts=None,processes=[])

bulk_retry_at=0
while True:
    begin=time.monotonic()
    try:
        inventory=gpu_inventory()
        tree=query_gpus() if begin>=bulk_retry_at or not inventory else None
        nodes=tree.findall('gpu') if tree is not None else []
        driver=text(tree,'driver_version') if tree is not None else ''
        gpus=[]
        if tree is not None and len(nodes)>=len(inventory):
            readings=list(enumerate(nodes))
        elif inventory:
            if begin>=bulk_retry_at:bulk_retry_at=begin+30
            readings=[]
            with ThreadPoolExecutor(max_workers=min(8,len(inventory))) as pool:
                samples=pool.map(query_gpus,(device['bus'] for device in inventory))
                for device,result in zip(inventory,samples):
                    node=result.find('gpu') if result is not None else None
                    if node is None:
                        gpus.append(unavailable_gpu(device))
                        continue
                    driver=driver or text(result,'driver_version')
                    readings.append((device['index'],node))
            if not readings:raise ValueError('All GPU queries failed')
        else:
            raise ValueError('GPU query failed')
        now=time.monotonic();details={};active=set()
        for index,g in readings:
            gpu={'index':index,'uuid':text(g,'uuid'),'name':text(g,'product_name'),'utilization':number(text(g,'utilization/gpu_util')),'memoryUsedMiB':number(text(g,'fb_memory_usage/used')),'memoryTotalMiB':number(text(g,'fb_memory_usage/total')),'temperature':number(text(g,'temperature/gpu_temp')),'fan':number(text(g,'fan_speed')),'powerWatts':number(text(g,'gpu_power_readings/power_draw') or text(g,'power_readings/power_draw')),'powerLimitWatts':number(text(g,'gpu_power_readings/power_limit') or text(g,'power_readings/power_limit')),'processes':[]}
            for p in g.findall('processes/process_info'):
                pid=int(text(p,'pid'))
                if pid not in details:details[pid]=process(pid,text(p,'process_name'),now)
                d=details[pid];active.add((pid,d['startTicks']))
                gpu['processes'].append(dict(d,type=text(p,'type'),memoryMiB=number(text(p,'used_memory'))))
            gpus.append(gpu)
        previous={key:value for key,value in previous.items() if key in active}
        print(json.dumps({'sampledAt':round(time.time()*1000),'hostname':os.uname().nodename,'driverVersion':driver,'gpus':sorted(gpus,key=lambda gpu:gpu['index'])},ensure_ascii=True),flush=True)
    except Exception:
        print(json.dumps({'error':'GPU_QUERY'}),flush=True)
    time.sleep(max(.2,3-(time.monotonic()-begin)))
`;
export const GPU_SAMPLER_COMMAND = "python3 -u -c '" + GPU_SAMPLER.replace(/'/g,"'\\''") + "'";
