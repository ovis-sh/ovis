"""Puts a PC to sleep and wakes it, while a phone keeps sending answers.

The PC is a Debian "nocloud" image in a virtual machine here (KVM), and the sleep is a real one (ACPI S3).
Usage: pc-sleep.py PC_PROGRAM IMAGE HOST SECONDS_ASLEEP [SECONDS_TO_WAIT [dump] [forgotten] [iroh]].
HOST "-" runs the phone here, from the folder of the PC program. "forgotten": the network has forgotten the PC's TCP
connections by the time it wakes, as after a long sleep (needs iptables, so run it in a container of its own).
"""
import json, os, re, shutil, socket, subprocess, sys, tempfile, threading, time

program, image, host, nap = *sys.argv[1:4], float(sys.argv[4])
patience = float(sys.argv[5]) if len(sys.argv) > 5 else 60
dir = tempfile.mkdtemp(prefix='pc-sleep-')
console = ''


def shell(text, wait_for=None, limit=60):
    global console
    seen = len(console)
    serial.sendall(text.encode() + b'\n')
    return until(wait_for, limit, seen) if wait_for else None


def until(pattern, limit=60, start=0):
    end = time.time() + limit
    while time.time() < end:
        if m := re.search(pattern, console[start:]):
            return m
        time.sleep(0.05)
    sys.exit(f'never on the console: {pattern}\n{console[-1500:]}')


def read_console():
    global console
    while data := serial.recv(65536):
        console += data.decode(errors='replace').replace('\r', '')


def qemu(command):
    monitor.write(json.dumps({'execute': command}) + '\n')
    monitor.flush()
    while 'return' not in (reply := json.loads(monitor.readline())):
        pass
    return reply['return']


def connect(name):
    s = socket.socket(socket.AF_UNIX)
    while True:
        try:
            s.connect(f'{dir}/{name}')
            return s
        except OSError:
            time.sleep(0.1)


subprocess.run(['qemu-img', 'create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', os.path.abspath(image), f'{dir}/disk'], check=True)
os.mkdir(f'{dir}/share')
shutil.copy(program, f'{dir}/share/pc')
credentials = ['passwd.plaintext-password.root=trial', 'firstboot.locale=C.UTF-8', 'firstboot.timezone=UTC', 'firstboot.keymap=us']
vm = subprocess.Popen(
    ['qemu-system-x86_64', '-machine', 'pc,accel=kvm', '-cpu', 'host', '-smp', '2', '-m', '1536', '-display', 'none',
     '-global', 'PIIX4_PM.disable_s3=0', '-drive', f'file={dir}/disk,if=virtio', '-nic', 'user,model=virtio-net-pci',
     '-virtfs', f'local,path={dir}/share,mount_tag=share,security_model=none',
     *[a for c in credentials for a in ('-smbios', f'type=11,value=io.systemd.credential:{c}')],
     '-serial', f'unix:{dir}/serial,server=on,wait=off', '-qmp', f'unix:{dir}/qmp,server=on,wait=off'])
phone = None
try:
    serial = connect('serial')
    threading.Thread(target=read_console, daemon=True).start()
    monitor = connect('qmp').makefile('rw')
    monitor.readline()
    qemu('qmp_capabilities')
    until('login: ')
    shell('root', 'Password: ')
    shell('trial', 'root@.*# ')
    # Copied, not run from the share: the share is dead after a sleep, and a program run from it hangs with it.
    shell(f'mkdir /s && mount -t 9p -o trans=virtio share /s && cp /s/pc /usr/local/bin/ && umount /s && (GOTRACEBACK=all pc -dir /root/t -v -text {"-iroh" if "iroh" in sys.argv else ""} < /dev/null > /root/out 2>&1 &)')
    code = shell('until grep ^ovis /root/out; do sleep 0.2; done', r'ovis\d\.\S+\n', 40).group(0).strip()

    where = 'run/sleep-' + os.path.basename(dir)
    run = f'mkdir -p {where}; exec ./phone -dir {where}'
    command = ['sh', '-c', f'cd {os.path.dirname(os.path.abspath(program))}; {run}'] if host == '-' else ['ssh', '-o', 'BatchMode=yes', host, f'cd conn-trial; {run}']
    phone = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    lines = []
    threading.Thread(target=lambda: [lines.append((time.time(), l.strip())) for l in phone.stdout], daemon=True).start()
    print(f'scan {code}\nresume\nsleep 4\nsend 20', file=phone.stdin, flush=True)
    time.sleep(8)
    if not any(' connected' in l for _, l in lines):
        sys.exit('no connection before the sleep')

    shell('echo mem > /sys/power/state')
    while qemu('query-status')['status'] != 'suspended':
        time.sleep(0.1)
    if 'forgotten' in sys.argv:
        sockets = subprocess.run(['ss', '-Htnp', 'state', 'established'], capture_output=True, text=True).stdout
        for port in re.findall(r':(\d+)\s+\S+:443\s.*qemu', sockets):
            for chain, end in ('OUTPUT', '--sport'), ('INPUT', '--dport'):
                subprocess.run(['iptables', '-I', chain, '-p', 'tcp', end, port, '-j', 'DROP'], check=True)
            print('  forgotten: a connection to port 443')
    time.sleep(nap)
    seen = len(console)
    qemu('system_wakeup')
    woke = time.time()
    until('suspend exit', 10, seen)  # now and then the virtual machine itself does not wake; that says nothing
    back = lambda: next((t for t, l in lines if t > woke and ' connected' in l), None)
    while time.time() < woke + patience and not back():
        time.sleep(0.02)
    print(f'asleep {nap:.0f} s:', f'connected again {back() - woke:.1f} s after waking' if back() else f'not back {patience:.0f} s after waking', flush=True)
    if 'dump' in sys.argv:
        shell('(ss -tinpo; pkill -QUIT -x pc; sleep 1; cat /root/out) | gzip | base64; echo fin""ished', 'finished', 60)
        open('pc-dump.b64', 'w').write(console[console.rindex('fin""ished') + 10:])
    else:
        time.sleep(3)
        print('state', file=phone.stdin, flush=True)
        time.sleep(1)
        s = json.loads(lines[-1][1].split(' goroutines')[0])
        typed = shell('cut -d\\" -f4 /root/t/answers.jsonl | sort | uniq -c | awk "{n+=1; if (\\$1>1) d+=1} END {print \\"typed\\", n, \\"twice\\", d+0}"', r'typed \d+ twice \d+', 10).group(0).strip()
        print(f"  answers confirmed {s['Answers']['N']}, still waiting {s['Unsent']}, on the PC: {typed}")
finally:
    if phone:
        phone.kill()
    vm.kill()
    shutil.rmtree(dir)
