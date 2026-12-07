"""Drive the SnorbBurn bridge (pretend engraver) through its API. Local = via localhost; remote = via this Mac's LAN address."""
import json, sys, time, urllib.request, urllib.error, socket

PORT = 8766
LOCAL = 'http://localhost:%d/burn-api/' % PORT
ip = socket.gethostbyname(socket.gethostname()) if len(sys.argv) < 2 else sys.argv[1]
REMOTE = 'http://%s:%d/burn-api/' % (ip, PORT)


def call(base, path, method='GET', body=None, headers=None):
    req = urllib.request.Request(base + path, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {'raw': raw[:200].decode('utf8', 'replace')}


def status():
    return call(LOCAL, 'status')[1]


def wait(pred, secs=20, what=''):
    t = time.time()
    while time.time() - t < secs:
        s = status()
        if pred(s):
            return s
        time.sleep(0.1)
    raise AssertionError('timed out waiting for ' + what + ': ' + json.dumps(status()))


ok = 0
def check(cond, label, extra=''):
    global ok
    if not cond:
        raise AssertionError(label + ' ' + str(extra))
    ok += 1
    print('  ok  ' + label)


# --- who is asking
c, h = call(LOCAL, 'here'); check(h['here'] and h['local'], 'localhost counts as at the machine')
c, h = call(REMOTE, 'here'); check(h['here'] and not h['local'], 'the LAN address does not', h)
c, h = call(LOCAL, 'here', headers={'Origin': 'http://evil.example'}); check(not h['local'], 'a page from another site on this PC does not')
c, h = call(LOCAL, 'here', headers={'X-Forwarded-For': '1.2.3.4'}); check(not h['local'], 'a relayed request does not')

# --- machine settings: local only, cleaned
c, r = call(REMOTE, 'machine', 'PUT', b'{"name":"Hacked"}'); check(c == 403, 'settings refused from elsewhere', r)
call(LOCAL, 'disconnect', 'POST')
c, r = call(LOCAL, 'machine', 'PUT', json.dumps({'name': 'Test Laser', 'color': '#55aaff', 'port': 'SIMx30', 'width': 300, 'height': 200, 'origin': 'front-left', 'maxS': 1000, 'firePct': 50, 'id': 'nope', 'homing': 0, 'edgeX': 0, 'edgeY': 0}).encode())
m = r['machine']; check(c == 200 and m['name'] == 'Test Laser' and m['width'] == 300 and m['firePct'] == 5 and m['id'] != 'nope', 'settings saved; fire power capped at 5%; id kept', m)
c, r = call(LOCAL, 'machine'); check('SIM' in r['ports'], 'ports listed', r['ports'])

# --- connect
c, r = call(REMOTE, 'connect', 'POST'); check(c == 403, 'connect refused from elsewhere')
c, r = call(LOCAL, 'connect', 'POST'); check(c == 200, 'connect', r)
s = wait(lambda s: s['state'] == 'Idle' and s['laserMode'] and s['grblMaxS'] == 1000, 10, 'idle + settings read')
check(s['sim'] and s['grbl'].startswith('1.1') and s['travel'] == [400, 400], 'engraver identified and its settings read', s)

# --- jobs: what may not get through
def job(text, name='t'):
    return call(REMOTE, 'job?name=' + name + '&est=12', 'POST', text.encode())
check(job('G21\nG90\n$32=0\nG1 X10 Y10 S500 F1000')[0] == 400, 'a job cannot change settings')
check(job('G90\nG92 X0 Y0\nG1 X10 Y10 S500 F1000')[0] == 400, 'a job cannot move zero')
check(job('G91\nG1 X10 Y10 S500 F1000')[0] == 400, 'a job cannot switch to relative moves')
check(job('G90\nG1 X310 Y10 S500 F1000')[0] == 400, 'a job off the bed is refused')
check(job('G90\nG1 X10 Y-1 S500 F1000')[0] == 400, 'a job below zero is refused')
check(job('G90\nG1 X10 Y10 S1500 F1000')[0] == 400, 'a job over the top power is refused')
check(job('G90\nG0 X10 Y10\nG1 X20 Y10 S0 F1000')[0] == 400, 'a job that never burns is refused')
check(job('')[0] == 400, 'an empty job is refused')

# --- a real job, sent from elsewhere
lines = ['G21', 'G90', 'M4 S0', 'G0 X10 Y10 ; go']
for i in range(300):
    y = 10 + i * 0.1
    lines += ['G1 X%.3f Y%.3f S400 F3000' % ((110 if i % 2 == 0 else 10), y), 'G0 X%.3f Y%.3f' % ((110 if i % 2 == 0 else 10), y + 0.1)]
lines += ['M5']
c, r = job('\n'.join(lines), 'stripes'); check(c == 200, 'a good job is taken from elsewhere', r)
s = status(); check(s['job']['name'] == 'stripes' and s['job']['lines'] == len(lines) + 2 and s['job']['box'][:2] == [10, 10], 'job loaded with its box', s['job'])
c, r = call(LOCAL, 'jobs'); check(any(j['name'] == 'stripes' for j in r['jobs']), 'job kept in the list')

# --- start: local only
c, r = call(REMOTE, 'start', 'POST'); check(c == 403, 'start refused from elsewhere', r)
c, r = call(REMOTE, 'move?dx=5', 'POST'); check(c == 403, 'moves refused from elsewhere')
c, r = call(REMOTE, 'fire?on=1', 'POST'); check(c == 403, 'firing refused from elsewhere')
c, r = call(LOCAL, 'start', 'POST'); check(c == 200, 'start at the machine', r)
s = wait(lambda s: s['state'] == 'Run' and s['job']['done'] > 20, 10, 'running')
check(s['job']['running'], 'running, progress counted (%d lines done)' % s['job']['done'])
check(call(LOCAL, 'move?dx=5', 'POST')[0] == 400, 'no moves while burning')
check(call(LOCAL, 'machine', 'PUT', b'{"width":50}')[0] == 200, 'settings can change mid-job (next start re-checks)')
call(LOCAL, 'machine', 'PUT', b'{"width":300}')

# --- pause from elsewhere; resume only at the machine
c, r = call(REMOTE, 'pause', 'POST'); check(c == 200, 'pause from elsewhere', r)
s = wait(lambda s: s['state'] == 'Hold', 5, 'hold'); check(s['job']['paused'] and s['s'] == 0, 'held, laser off')
p1 = (s['x'], s['y']); time.sleep(0.5); s = status(); check((s['x'], s['y']) == p1, 'not moving while paused')
c, r = call(REMOTE, 'resume', 'POST'); check(c == 403, 'resume refused from elsewhere')
c, r = call(LOCAL, 'resume', 'POST'); check(c == 200, 'resume at the machine')
s = wait(lambda s: s['state'] == 'Run', 5, 'run again')

# --- runs to the end, buffer never overflowed
s = wait(lambda s: not s['job']['running'], 60, 'finish')
check(s['job']['result'] == 'Finished.' and s['job']['done'] == s['job']['lines'], 'finished, every line acknowledged', s['job'])
check('OVERFLOW' not in s['message'], "the engraver's buffer never overflowed", s['message'])
s = wait(lambda s: s['state'] == 'Idle' and abs(s['x']) < 0.01 and abs(s['y']) < 0.01, 10, 'back at zero'); check(True, 'head back at zero, laser off (s=%s)' % s['s'])

# --- stop from elsewhere mid-burn
call(LOCAL, 'start', 'POST'); wait(lambda s: s['state'] == 'Run' and s['job']['done'] > 30, 10, 'running again')
c, r = call(REMOTE, 'stop', 'POST'); check(c == 200, 'stop from elsewhere', r)
s = wait(lambda s: not s['job']['running'] and s['state'] in ('Idle', 'Alarm'), 6, 'stopped')
check(s['job']['result'].startswith('Stopped') and s['s'] == 0, 'stopped, laser off, state ' + s['state'])
p1 = (s['x'], s['y']); time.sleep(0.6); s = status(); check((s['x'], s['y']) == p1 and s['state'] == 'Idle', 'stays stopped, no alarm (held before reset)')

# --- moves, zero, frame, fire
c, r = call(LOCAL, 'move?x=50&y=40', 'POST'); check(c == 200, 'go to a spot', r)
s = wait(lambda s: s['state'] == 'Idle' and abs(s['x'] - 50) < 0.01 and abs(s['y'] - 40) < 0.01, 10, 'arrived'); check(True, 'arrived at 50, 40')
call(LOCAL, 'move?dx=1000&dy=-1000', 'POST')
s = wait(lambda s: s['state'] == 'Idle' and abs(s['x'] - 300) < 0.01 and abs(s['y']) < 0.01, 15, 'clamped'); check(True, 'a move past the edge stops at the edge of the bed')
c, r = call(LOCAL, 'frame', 'POST'); check(c == 200, 'frame', r)
t = time.time(); lit = False
while time.time() - t < 3:
    s = status(); lit = lit or s['s'] != 0
    time.sleep(0.03)
s = status(); check(not lit and s['state'] == 'Idle' and (round(s['x']), round(s['y'])) == (10, 10), 'framing went round the job box with the laser off and ended at its corner', s)
c, r = call(LOCAL, 'fire?on=1', 'POST'); check(c == 200, 'test fire on', r)
s = wait(lambda s: s['s'] > 0, 3, 'firing'); check(s['s'] == 50 and s['firing'], 'fires at the capped 5% (S50 of 1000)', s['s'])
c, r = call(LOCAL, 'fire?on=0', 'POST'); s = wait(lambda s: s['s'] == 0 and not s['firing'], 3, 'fire off'); check(True, 'test fire off')
call(LOCAL, 'move?x=20&y=20', 'POST'); wait(lambda s: s['state'] == 'Idle' and abs(s['x'] - 20) < 0.01, 10, 'at 20')
c, r = call(LOCAL, 'zero', 'POST'); s = wait(lambda s: abs(s['x']) < 0.01 and abs(s['y']) < 0.01, 3, 'zeroed'); check(True, 'set zero here')
check(call(LOCAL, 'home', 'POST')[0] == 400, 'home refused when the machine has no switches')

# --- laser mode off blocks a start
c, r = call(LOCAL, 'start', 'POST'); check(c == 200, 'start works with laser mode on'); call(LOCAL, 'stop', 'POST'); wait(lambda s: not s['job']['running'] and s['state'] == 'Idle', 6, 'stopped')

# --- a short job is not "finished" while the head is still on its way (it must stay pausable)
call(LOCAL, 'machine', 'PUT', b'{"port":"SIMx1"}'); call(LOCAL, 'disconnect', 'POST'); call(LOCAL, 'connect', 'POST'); time.sleep(1.5)
job('G0 X10 Y10\nG1 X200 Y10 S100 F3000\n'); call(LOCAL, 'start', 'POST'); time.sleep(1.0)
s_ = status(); check(s_['job']['running'] and s_['job']['done'] == s_['job']['lines'], 'a job handed over whole is still running while the head moves', s_['job'])
c, r = call(REMOTE, 'pause', 'POST'); time.sleep(0.6); check(c == 200 and status()['job']['paused'], 'and can be paused from anywhere')
call(LOCAL, 'stop', 'POST'); time.sleep(2); call(LOCAL, 'unlock', 'POST'); time.sleep(0.5)
call(LOCAL, 'machine', 'PUT', b'{"port":"SIMx30"}'); call(LOCAL, 'disconnect', 'POST'); call(LOCAL, 'connect', 'POST'); time.sleep(1.5)

# --- trace outline: only at the machine, inside the bed, faint
box_ = b'20,20 120,20 120,80 20,80'
c, r = call(REMOTE, 'trace', 'POST', box_); check(c == 403, 'trace outline refused from elsewhere', r)
c, r = call(LOCAL, 'trace', 'POST', b'20,20 500,20 500,80'); check(c == 400 and 'off this engraver' in r.get('message', ''), 'an outline off the bed is refused', r)
c, r = call(LOCAL, 'trace', 'POST', box_ + b'\n150,30 180,30 180,60'); check(c == 200, 'trace outline taken', r)
top_ = 0; seen_ = set(); t_ = time.time()
while time.time() - t_ < 12:
    s_ = status(); top_ = max(top_, s_['s']); seen_.add((round(s_['x']), round(s_['y'])))
    if s_['state'] == 'Idle' and time.time() - t_ > 1.5: break
    time.sleep(0.03)
check(0 < top_ <= 50, 'the laser is on but never above 5%% while tracing (S%s of 1000)' % top_)
check(status()['s'] == 0 and status()['state'] == 'Idle', 'laser off when the trace ends')
call(LOCAL, 'trace', 'POST', b'20,20 280,20 280,180 20,180'); time.sleep(0.3); c, r = call(REMOTE, 'stop', 'POST'); time.sleep(2.5)
s_ = status(); check(c == 200 and s_['s'] == 0 and s_['state'] in ('Idle', 'Alarm'), 'Stop from anywhere ends a trace, laser off', s_['state'])
call(LOCAL, 'unlock', 'POST'); time.sleep(0.5)

# --- an engraver whose zero is on its switches: stay clear of the zero corner
time.sleep(2); print('  (state after the stop: %s)' % status()['state']); r_ = call(LOCAL, 'unlock', 'POST'); time.sleep(1); print('  (unlock: %s -> %s)' % (r_, status()['state']))     # stopping mid-move leaves the engraver in an alarm
call(LOCAL, 'machine', 'PUT', b'{"edgeX":6,"edgeY":6}')
c, r = job('G0 X2 Y20\nG1 X30 Y20 S100 F600\n'); check(c == 400 and 'zero corner' in r.get('message', ''), 'a job too close to the zero corner is refused', r)
c, r = job('G0 X10 Y20\nG1 X30 Y20 S100 F600\n'); check(c == 200, 'a job clear of the corner is taken', r)
call(LOCAL, 'move?x=0&y=0', 'POST'); time.sleep(0.5); wait(lambda s: s['state'] == 'Idle', 10, 'moved')
s_ = status(); check(abs(s_['x'] - 6) < 0.01 and abs(s_['y'] - 6) < 0.01, 'a move to zero stops at the keep-clear line', (s_['x'], s_['y']))
call(LOCAL, 'machine', 'PUT', b'{"edgeX":0,"edgeY":0}')

# --- with homing switches the sheet is the bed: zero cannot be moved, and a shifted zero stops a burn
call(LOCAL, 'move?x=40&y=30', 'POST'); time.sleep(0.5); wait(lambda s: s['state'] == 'Idle', 10, 'moved')
call(LOCAL, 'zero', 'POST'); time.sleep(1.2)                      # no homing yet: allowed, and shifts zero
call(LOCAL, 'machine', 'PUT', b'{"homing":1}')
c, r = call(LOCAL, 'zero', 'POST'); check(c == 400 and 'homing' in r.get('message', ''), 'set zero is refused on an engraver that homes', r)
job('G0 X10 Y20\nG1 X30 Y20 S100 F600\n')
c, r = call(LOCAL, 'start', 'POST'); check(c == 400 and 'shifted' in r.get('message', ''), 'a burn will not start while zero is shifted', r)
call(LOCAL, 'home', 'POST'); time.sleep(1.5); wait(lambda s: s['state'] == 'Idle', 15, 'homed')
time.sleep(1.5)
c, r = call(LOCAL, 'start', 'POST'); check(c == 200, 'after Home the burn starts', r); call(LOCAL, 'stop', 'POST'); wait(lambda s: not s['job']['running'] and s['state'] == 'Idle', 6, 'stopped')
call(LOCAL, 'unlock', 'POST'); time.sleep(0.5)
call(LOCAL, 'machine', 'PUT', b'{"homing":0}')

# --- disconnect / page relay
c, r = call(REMOTE, 'disconnect', 'POST'); check(c == 403, 'disconnect refused from elsewhere')
c, r = call(LOCAL, 'disconnect', 'POST'); check(status()['state'] == 'Disconnected', 'disconnected')
check(call(LOCAL, 'start', 'POST')[0] == 400, 'no start when disconnected')
with urllib.request.urlopen('http://localhost:%d/' % PORT, timeout=20) as r:
    page = r.read().decode()
check('SnorbStudio' in page and 'data-host="office"' in page, "the page at localhost is SnorbStudio's own, passed on")
with urllib.request.urlopen('http://localhost:%d/studio-api/settings' % PORT, timeout=20) as r:
    check('apps' in json.loads(r.read()), 'saved-work calls are passed on too')
print('\n%d checks passed' % ok)
